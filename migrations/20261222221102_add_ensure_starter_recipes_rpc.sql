-- ensure_starter_recipes: idempotently copy a curated starter recipe catalog
-- into the signed-in user's OWN rows (source='seed'), concurrency-safe.
--
-- Same security contract as the other RPCs (SECURITY DEFINER, owner amplify_admin,
-- search_path = '', schema-qualified names, auth.uid() ownership, execute granted
-- only to authenticated). The application supplies the catalog payload, but an
-- authenticated caller is NOT trusted on that basis: the payload is fully
-- validated here, ownership is derived from the session, and catalog size is
-- capped.
--
-- Concurrency safety: a per-owner TRANSACTION-level advisory lock
-- (pg_advisory_xact_lock over a hash of the owner id) serializes concurrent
-- initializations for the same user, so two simultaneous requests cannot both
-- pass the "already seeded?" check and double-insert. A plain count check alone
-- would not prevent that race; the lock does. The lock is released automatically
-- at COMMIT/ROLLBACK.
--
-- Idempotency: seeds only when the user currently has ZERO source='seed' recipes.
--  * Repeat calls after a successful seed are no-ops (returns 0).
--  * User-created recipes (source='user') are never counted, touched, or
--    overwritten — the guard and the insert both scope to source='seed'.
--  * If a user deletes SOME starter recipes but keeps others, the remaining
--    seed rows make the guard see a non-empty set, so nothing is re-seeded
--    (no duplicates of the kept ones, no resurrection of the deleted ones).
--  * If a user deletes ALL starter recipes, the guard sees zero and a later
--    explicit call re-seeds the full catalog fresh. Re-seeding is never
--    automatic; it happens only when the application calls this RPC again.
--
-- Rollback: any RAISE (bad payload, invalid ingredients) rolls back every insert
-- in this call, so the user is never left partially seeded.
create or replace function public.ensure_starter_recipes(p_recipes jsonb)
returns table (out_inserted int, out_already_seeded boolean)
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid       text;
  v_existing  int;
  v_count     int;
  v_recipe    jsonb;
  v_title     text;
  v_cost      numeric;
  v_prep      int;
  v_tags      jsonb;
  v_ingr      jsonb;
  v_inserted  int := 0;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'ensure_starter_recipes requires an authenticated user';
  end if;

  if p_recipes is null or jsonb_typeof(p_recipes) <> 'array' then
    raise exception 'recipes must be a json array';
  end if;

  v_count := jsonb_array_length(p_recipes);
  -- Catalog size limits: a non-empty, bounded set. The curated catalog is ~14;
  -- 50 is a generous ceiling that still rejects an abusive payload.
  if v_count < 1 or v_count > 50 then
    raise exception 'starter catalog must contain between 1 and 50 recipes (got %)', v_count;
  end if;

  -- Serialize concurrent initializations for THIS user.
  perform pg_advisory_xact_lock(hashtext(v_uid || ':starter-seed'));

  -- Idempotency guard (inside the lock): only seed when no seed recipe exists.
  select count(*) into v_existing
    from public.recipes r
   where r.owner_id = v_uid and r.source = 'seed';
  if v_existing > 0 then
    return query select 0, true;
    return;
  end if;

  for v_recipe in select * from jsonb_array_elements(p_recipes)
  loop
    if jsonb_typeof(v_recipe) <> 'object' then
      raise exception 'each recipe must be a json object';
    end if;

    v_title := v_recipe->>'title';
    v_cost  := (v_recipe->>'cost_per_serving')::numeric;
    v_prep  := (v_recipe->>'prep_minutes')::int;
    v_tags  := coalesce(v_recipe->'tags', '[]'::jsonb);
    v_ingr  := v_recipe->'ingredients';

    if v_title is null or char_length(v_title) = 0 then
      raise exception 'recipe title is required';
    end if;
    if v_cost is null or v_cost < 0 or round(v_cost, 2) <> v_cost then
      raise exception 'recipe cost_per_serving must be a non-negative amount with at most two decimals';
    end if;
    if v_prep is null or v_prep < 0 then
      raise exception 'recipe prep_minutes must be a non-negative integer';
    end if;
    if jsonb_typeof(v_tags) <> 'array' then
      raise exception 'recipe tags must be a json array';
    end if;
    -- Validate the ingredient array with the SAME validator the recipes table
    -- CHECK uses (non-empty name, strictly positive numeric quantity, canonical
    -- unit), so a seeded recipe can never violate the table constraint.
    if not public.recipe_ingredients_valid(v_ingr) then
      raise exception 'recipe "%" has invalid ingredients', v_title;
    end if;

    insert into public.recipes
      (owner_id, title, ingredients, cost_per_serving, prep_minutes, tags, source)
    values
      (v_uid, v_title, v_ingr, v_cost, v_prep, v_tags, 'seed');
    v_inserted := v_inserted + 1;
  end loop;

  return query select v_inserted, false;
end;
$func$;

revoke all on function public.ensure_starter_recipes(jsonb) from public, anon;
grant execute on function public.ensure_starter_recipes(jsonb) to authenticated;
