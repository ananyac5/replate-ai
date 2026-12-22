-- Corrective migration (follows the migration-8 precedent of remediating a function
-- via a new migration rather than editing an applied, checksum-locked file).
--
-- The confirm_plan added in 20261222173318 declared RETURNS TABLE (..., status text, ...).
-- That output column named "status" collides with meal_plans.status inside the function
-- body (error 42702, "column reference \"status\" is ambiguous"). The fix renames the
-- OUT columns to out_* so they can never shadow a table column, and otherwise preserves
-- the function's behaviour and security contract verbatim (SECURITY DEFINER, owner
-- amplify_admin, search_path = '', schema-qualified names, auth.uid() ownership check,
-- stale-version and duplicate-confirmation rejection, atomic archive-then-activate,
-- per-entry recipe ownership, execute granted only to authenticated).
--
-- Renaming OUT parameters changes the function's return row type, which
-- CREATE OR REPLACE cannot do, so the old definition is dropped first.
drop function if exists public.confirm_plan(bigint, int, jsonb);

create function public.confirm_plan(
  p_plan_id           bigint,
  p_expected_version  int,
  p_entries           jsonb
)
returns table (out_plan_id bigint, out_version int, out_status text, out_entry_count int)
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid        text;
  v_version    int;
  v_status     text;
  v_count      int;
  v_entry      jsonb;
  v_recipe_id  bigint;
  v_urgency    numeric;
  v_savings    numeric;
  v_inputs     jsonb;
  v_plan_date  date;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'confirm_plan requires an authenticated user';
  end if;

  if p_plan_id is null then
    raise exception 'plan id is required';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'a valid expected version is required';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'entries must be a json array';
  end if;

  select mp.version, mp.status
    into v_version, v_status
    from public.meal_plans mp
   where mp.id = p_plan_id
     and mp.owner_id = v_uid
   for update;

  if not found then
    raise exception 'meal plan not found or not owned by caller';
  end if;

  if v_version <> p_expected_version then
    raise exception 'stale plan version: expected %, found %', p_expected_version, v_version;
  end if;

  if v_status = 'active' then
    raise exception 'plan version % is already active (duplicate confirmation)', v_version;
  end if;

  update public.meal_plans mp
     set status = 'archived'
   where mp.owner_id = v_uid
     and mp.status = 'active'
     and mp.id <> p_plan_id;

  update public.meal_plans mp
     set status = 'active'
   where mp.id = p_plan_id
     and mp.owner_id = v_uid;

  delete from public.plan_entries pe
   where pe.owner_id = v_uid
     and pe.plan_id = p_plan_id;

  for v_entry in select * from jsonb_array_elements(p_entries)
  loop
    if jsonb_typeof(v_entry) <> 'object' then
      raise exception 'each entry must be a json object';
    end if;

    v_plan_date := (v_entry->>'plan_date')::date;
    v_recipe_id := (v_entry->>'recipe_id')::bigint;
    v_urgency   := (v_entry->>'urgency_score')::numeric;
    v_savings   := coalesce((v_entry->>'projected_savings')::numeric, 0);
    v_inputs    := coalesce(v_entry->'score_inputs', '{}'::jsonb);

    if v_plan_date is null then
      raise exception 'entry plan_date is required';
    end if;
    if v_recipe_id is null then
      raise exception 'entry recipe_id is required';
    end if;
    if v_urgency is null or v_urgency < 0 or v_urgency::text in ('NaN', 'Infinity', '-Infinity') then
      raise exception 'entry urgency_score must be a finite, non-negative number';
    end if;
    if round(v_urgency, 3) <> v_urgency then
      raise exception 'entry urgency_score must not exceed three decimal places';
    end if;
    if v_savings < 0 or v_savings::text in ('NaN', 'Infinity', '-Infinity') then
      raise exception 'entry projected_savings must be a finite, non-negative number';
    end if;
    if round(v_savings, 2) <> v_savings then
      raise exception 'entry projected_savings must not exceed two decimal places';
    end if;
    if jsonb_typeof(v_inputs) <> 'object' then
      raise exception 'entry score_inputs must be a json object';
    end if;

    insert into public.plan_entries
      (owner_id, plan_id, plan_date, recipe_id, urgency_score, score_inputs, projected_savings)
    values
      (v_uid, p_plan_id, v_plan_date, v_recipe_id, v_urgency, v_inputs, v_savings);
  end loop;

  select count(*)::int into v_count
    from public.plan_entries pe
   where pe.owner_id = v_uid and pe.plan_id = p_plan_id;

  return query select p_plan_id, v_version, 'active'::text, v_count;
end;
$func$;

revoke all on function public.confirm_plan(bigint, int, jsonb) from public, anon;
grant execute on function public.confirm_plan(bigint, int, jsonb) to authenticated;
