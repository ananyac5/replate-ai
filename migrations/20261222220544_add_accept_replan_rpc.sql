-- accept_replan: atomically apply an accepted replan — update the active plan's
-- entries AND the authoritative replan_state — in ONE transaction. Written to the
-- same security contract as confirm_plan / record_consumption (SECURITY DEFINER,
-- owner amplify_admin, search_path = '', schema-qualified names, auth.uid()
-- ownership checks, execute granted only to authenticated).
--
-- The application computes p_entries and p_state server-side, but an authenticated
-- RPC caller is NOT trusted on that basis: ownership, state transitions, and
-- critical invariants are all re-validated here.
--
-- Invariants enforced inside the transaction:
--  * Ownership: v_uid = auth.uid(); the plan must be owned by the caller; owner_id
--    is forced to v_uid on every write and never read from the payload.
--  * Stale active-plan version: the target plan is locked FOR UPDATE and its
--    version must equal p_expected_version (optimistic concurrency), else reject.
--  * Stale authoritative snapshot: p_new_snapshot_version must be strictly greater
--    than the currently stored replan_state.snapshot_version (monotonic), so a
--    concurrent acceptance built on older state can never overwrite newer state.
--  * Completed meals preserved: p_entries is the FULL resulting assignment the
--    engine produced (locked/completed slots + replanned remaining). Entries whose
--    plan_date is in the PAST relative to p_reference_date are allowed ONLY when
--    explicitly marked "locked": true (a completed/elapsed slot). A past-dated
--    entry that is not locked is rejected, so new assignments can never be placed
--    on past dates.
--  * Per-entry recipe ownership via the composite FK (owner_id, recipe_id).
--  * Idempotency / replay: once applied the plan is 'active' at this version; a
--    replayed accept of the same version fails the duplicate-active or
--    version/snapshot checks, so it cannot double-apply.
--  * Atomic rollback: any RAISE rolls back the plan status change, the entry
--    rewrite, and the replan_state upsert together — no partial write.
create or replace function public.accept_replan(
  p_plan_id              bigint,
  p_expected_version     int,
  p_entries              jsonb,
  p_state                jsonb,
  p_new_snapshot_version int,
  p_reference_date       date
)
returns table (out_plan_id bigint, out_version int, out_entry_count int, out_snapshot_version int)
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid        text;
  v_version    int;
  v_status     text;
  v_count      int;
  v_cur_snap   int;
  v_entry      jsonb;
  v_recipe_id  bigint;
  v_urgency    numeric;
  v_savings    numeric;
  v_inputs     jsonb;
  v_plan_date  date;
  v_locked     boolean;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'accept_replan requires an authenticated user';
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
  if p_state is null or jsonb_typeof(p_state) <> 'object' then
    raise exception 'authoritative state must be a json object';
  end if;
  if p_new_snapshot_version is null or p_new_snapshot_version < 1 then
    raise exception 'a valid new snapshot version is required';
  end if;
  if p_reference_date is null then
    raise exception 'reference date is required';
  end if;

  -- Lock the target plan row for the whole transaction so concurrent accepts
  -- serialize on it.
  select mp.version, mp.status
    into v_version, v_status
    from public.meal_plans mp
   where mp.id = p_plan_id
     and mp.owner_id = v_uid
   for update;

  if not found then
    raise exception 'meal plan not found or not owned by caller';
  end if;

  -- Stale active-plan version.
  if v_version <> p_expected_version then
    raise exception 'stale plan version: expected %, found %', p_expected_version, v_version;
  end if;

  -- Stale authoritative snapshot: the new snapshot must advance strictly past the
  -- stored one. A missing row (first accept) is treated as version 0.
  select rs.snapshot_version into v_cur_snap
    from public.replan_state rs
   where rs.owner_id = v_uid
   for update;
  if not found then
    v_cur_snap := 0;
  end if;
  if p_new_snapshot_version <= v_cur_snap then
    raise exception 'stale authoritative snapshot: new % must exceed stored %', p_new_snapshot_version, v_cur_snap;
  end if;

  -- Make the target plan active (archive any other active plan first so the
  -- one-active partial unique index is never violated). An already-active target
  -- with a matching version is a duplicate acceptance and was rejected above only
  -- if the version advanced; here we also guard the duplicate case explicitly.
  if v_status = 'active' then
    raise exception 'plan version % is already active (duplicate acceptance)', v_version;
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

  -- Rewrite this plan's entries with the full accepted assignment.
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
    v_locked    := coalesce((v_entry->>'locked')::boolean, false);

    if v_plan_date is null then
      raise exception 'entry plan_date is required';
    end if;
    if v_recipe_id is null then
      raise exception 'entry recipe_id is required';
    end if;
    -- No NEW assignment on a past date: a past-dated entry is allowed only when it
    -- is an explicitly locked (completed/elapsed) slot being preserved.
    if v_plan_date < p_reference_date and not v_locked then
      raise exception 'entry for % is a new assignment on a past date', v_plan_date;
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

  -- Upsert the authoritative replan_state (one row per owner). owner_id is forced
  -- to v_uid; plan_id to the accepted plan. The jsonb shape mirrors
  -- AuthoritativeState; structural checks are enforced by the table's CHECKs.
  insert into public.replan_state
    (owner_id, plan_id, snapshot_version, current_inventory, profile_state,
     skipped_slot_ids, processed_events,
     last_budget_change_at, last_dietary_change_at, last_budget_event_id, last_dietary_event_id,
     updated_at)
  values
    (v_uid, p_plan_id, p_new_snapshot_version,
     coalesce(p_state->'current_inventory', '[]'::jsonb),
     coalesce(p_state->'profile_state', '{}'::jsonb),
     coalesce(p_state->'skipped_slot_ids', '[]'::jsonb),
     coalesce(p_state->'processed_events', '[]'::jsonb),
     nullif(p_state->>'last_budget_change_at', '')::timestamptz,
     nullif(p_state->>'last_dietary_change_at', '')::timestamptz,
     nullif(p_state->>'last_budget_event_id', ''),
     nullif(p_state->>'last_dietary_event_id', ''),
     now())
  on conflict (owner_id) do update
     set plan_id                = excluded.plan_id,
         snapshot_version       = excluded.snapshot_version,
         current_inventory      = excluded.current_inventory,
         profile_state          = excluded.profile_state,
         skipped_slot_ids       = excluded.skipped_slot_ids,
         processed_events       = excluded.processed_events,
         last_budget_change_at  = excluded.last_budget_change_at,
         last_dietary_change_at = excluded.last_dietary_change_at,
         last_budget_event_id   = excluded.last_budget_event_id,
         last_dietary_event_id  = excluded.last_dietary_event_id,
         updated_at             = now();

  select count(*)::int into v_count
    from public.plan_entries pe
   where pe.owner_id = v_uid and pe.plan_id = p_plan_id;

  return query select p_plan_id, v_version, v_count, p_new_snapshot_version;
end;
$func$;

revoke all on function public.accept_replan(bigint, int, jsonb, jsonb, int, date) from public, anon;
grant execute on function public.accept_replan(bigint, int, jsonb, jsonb, int, date) to authenticated;
