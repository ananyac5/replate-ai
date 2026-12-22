-- Two hardened SECURITY DEFINER RPCs, written to the same security contract as
-- record_consumption (migration 8): owner = amplify_admin, set search_path = '',
-- schema-qualified names throughout, an explicit auth.uid() check as the first step,
-- early NULL/finite/decimal-scale validation, execute revoked from PUBLIC and anon and
-- granted only to authenticated, and no leakage of other users' rows.

-- =====================================================================================
-- confirm_plan: atomically promote a draft/target meal_plans row to 'active'.
--
-- Atomicity + correctness guarantees (all inside one transaction; any RAISE rolls the
-- whole thing back, so a partially confirmed plan can never persist):
--   * ownership: the target plan must be owned by the caller.
--   * stale-version rejection: p_expected_version must equal the target row's version;
--     a mismatch means the caller is acting on a superseded view and is refused.
--   * duplicate-confirmation rejection: the target must currently be 'stale' or
--     'archived' (i.e. a not-yet-active draft/version). A plan that is already 'active'
--     cannot be confirmed again -> duplicate confirmations are refused.
--   * single active plan: any currently-active plan for the caller is moved to 'archived'
--     BEFORE the target is set 'active', so the meal_plans_one_active partial unique index
--     is never violated and promotion is all-or-nothing.
--   * plan entries: p_entries (a JSON array of slots) are inserted for the target plan.
--     Each recipe_id is checked to belong to the caller, so entries can never reference
--     another user's recipe. Entries already attached to the target are replaced.
--
-- p_entries element shape (missing optional fields default): {
--   "plan_date": "YYYY-MM-DD", "recipe_id": <bigint>, "urgency_score": <numeric>,
--   "score_inputs": {..} (optional object), "projected_savings": <numeric> (optional)
-- }
create or replace function public.confirm_plan(
  p_plan_id           bigint,
  p_expected_version  int,
  p_entries           jsonb
)
returns table (plan_id bigint, version int, status text, entry_count int)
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

  -- Lock the target row for the duration of the transaction so a concurrent confirm
  -- of the same plan cannot interleave between the version check and the promotion.
  select mp.version, mp.status
    into v_version, v_status
    from public.meal_plans mp
   where mp.id = p_plan_id
     and mp.owner_id = v_uid
   for update;

  if not found then
    raise exception 'meal plan not found or not owned by caller';
  end if;

  -- stale-version rejection
  if v_version <> p_expected_version then
    raise exception 'stale plan version: expected %, found %', p_expected_version, v_version;
  end if;

  -- duplicate-confirmation rejection: an already-active plan cannot be re-confirmed
  if v_status = 'active' then
    raise exception 'plan version % is already active (duplicate confirmation)', v_version;
  end if;

  -- archive the current active plan (if any) BEFORE activating the target so the
  -- one-active partial unique index is never transiently violated.
  update public.meal_plans
     set status = 'archived'
   where owner_id = v_uid
     and status = 'active'
     and id <> p_plan_id;

  -- promote the target
  update public.meal_plans
     set status = 'active'
   where id = p_plan_id
     and owner_id = v_uid;

  -- replace this plan's entries with the confirmed set
  delete from public.plan_entries
   where owner_id = v_uid
     and plan_id = p_plan_id;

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

    -- the composite FK (owner_id, recipe_id) -> recipes already refuses another user's
    -- recipe; owner_id is forced to the caller here as defence in depth.
    insert into public.plan_entries
      (owner_id, plan_id, plan_date, recipe_id, urgency_score, score_inputs, projected_savings)
    values
      (v_uid, p_plan_id, v_plan_date, v_recipe_id, v_urgency, v_inputs, v_savings);
  end loop;

  select count(*)::int into v_count
    from public.plan_entries
   where owner_id = v_uid and plan_id = p_plan_id;

  return query select p_plan_id, v_version, 'active'::text, v_count;
end;
$func$;

revoke all on function public.confirm_plan(bigint, int, jsonb) from public, anon;
grant execute on function public.confirm_plan(bigint, int, jsonb) to authenticated;

-- =====================================================================================
-- record_grocery_spend: the only sanctioned write path into grocery_spend (INSERT was
-- revoked from authenticated in migration 10). Records measured out-of-pocket spend,
-- kept independent of any meal-plan version.
--
--   * ownership: owner_id is forced to auth.uid(), never taken from the caller.
--   * period anchor: p_period_anchor is stored as-is (a fixed date the caller computed
--     for the budget window), not derived from now(), so attribution is stable over time.
--   * idempotency: when p_external_ref is supplied, a duplicate call maps to the existing
--     row via the partial unique index and returns was_duplicate = true WITHOUT inserting a
--     second row, so recorded spend is never double-counted on retry.
create or replace function public.record_grocery_spend(
  p_amount        numeric,
  p_budget_period text,
  p_period_anchor date,
  p_external_ref  text,
  p_note          text
)
returns table (spend_id bigint, was_duplicate boolean)
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid       text;
  v_spend_id  bigint;
  v_existing  bigint;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'record_grocery_spend requires an authenticated user';
  end if;

  if p_amount is null or p_amount < 0 or p_amount::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception 'spend amount must be a finite, non-negative number';
  end if;
  if round(p_amount, 2) <> p_amount then
    raise exception 'spend amount must not exceed two decimal places';
  end if;
  if p_budget_period is null or p_budget_period not in ('weekly', 'monthly') then
    raise exception 'budget period must be weekly or monthly';
  end if;
  if p_period_anchor is null then
    raise exception 'period anchor date is required';
  end if;

  -- idempotency short-circuit
  if p_external_ref is not null then
    select id into v_existing
      from public.grocery_spend
     where owner_id = v_uid and external_ref = p_external_ref;
    if found then
      return query select v_existing, true;
      return;
    end if;
  end if;

  insert into public.grocery_spend
    (owner_id, amount, budget_period, period_anchor, external_ref, note)
  values
    (v_uid, p_amount, p_budget_period, p_period_anchor, p_external_ref, p_note)
  returning id into v_spend_id;

  return query select v_spend_id, false;
end;
$func$;

revoke all on function public.record_grocery_spend(numeric, text, date, text, text) from public, anon;
grant execute on function public.record_grocery_spend(numeric, text, date, text, text) to authenticated;
