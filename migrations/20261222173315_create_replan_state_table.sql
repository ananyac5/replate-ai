-- replan_state: durable persistence of the replanner's AuthoritativeState so that
-- skipped slots, processed-event fingerprints, snapshot versions, and last-change
-- ordering survive across separate replan calls (the engine itself is stateless and
-- carries this forward via ReplanInput.priorState + InventorySnapshot.processedEvents).
--
-- One row per user (unique owner index): the latest authoritative state. Reads never
-- create it; it is written only when a plan is confirmed or a replan is accepted.
-- A row is NOT auto-created by dashboard reads; absence simply means "no plan yet".
--
-- Columns mirror engine/replanning/types.ts AuthoritativeState exactly:
--   snapshot_version        -> AuthoritativeState.snapshotVersion / InventorySnapshot.snapshotVersion
--   current_inventory       -> AuthoritativeState.currentInventory (ReplanInventoryBatch[])
--   profile_state           -> AuthoritativeState.profile (OptimizerProfile)
--   skipped_slot_ids        -> AuthoritativeState.skippedSlotIds
--   processed_events        -> AuthoritativeState.nextProcessedEvents (ProcessedEventRecord[]:
--                              {eventId, fingerprint}) — the processed-event fingerprints,
--                              event IDs that guarantee a recorded event is never folded in twice
--   last_budget_change_at   -> AuthoritativeState.lastBudgetChangeAt   (ordering timestamp)
--   last_dietary_change_at  -> AuthoritativeState.lastDietaryChangeAt  (ordering timestamp)
--   last_budget_event_id    -> AuthoritativeState.lastBudgetEventId    (ordering event id)
--   last_dietary_event_id   -> AuthoritativeState.lastDietaryEventId   (ordering event id)
-- plan_id links the state to the meal_plans version it was produced against, so a
-- confirmed plan and its authoritative state move together.
create table public.replan_state (
  id                     bigint generated always as identity primary key,
  owner_id               text not null default auth.uid() references auth."user"(id) on delete cascade,
  plan_id                bigint not null,
  snapshot_version       int not null check (snapshot_version >= 0),
  current_inventory      jsonb not null default '[]'::jsonb check (jsonb_typeof(current_inventory) = 'array'),
  profile_state          jsonb not null check (jsonb_typeof(profile_state) = 'object'),
  skipped_slot_ids       jsonb not null default '[]'::jsonb check (jsonb_typeof(skipped_slot_ids) = 'array'),
  processed_events       jsonb not null default '[]'::jsonb check (jsonb_typeof(processed_events) = 'array'),
  last_budget_change_at  timestamptz,
  last_dietary_change_at timestamptz,
  last_budget_event_id   text,
  last_dietary_event_id  text,
  updated_at             timestamptz not null default now(),
  constraint replan_state_plan_fk foreign key (owner_id, plan_id)
    references public.meal_plans (owner_id, id) on delete restrict
);

-- one authoritative state per user
create unique index replan_state_owner_key on public.replan_state (owner_id);
create index replan_state_owner_plan_idx on public.replan_state (owner_id, plan_id);

alter table public.replan_state enable row level security;

create policy "replan_state_select_own" on public.replan_state for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "replan_state_insert_own" on public.replan_state for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "replan_state_update_own" on public.replan_state for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "replan_state_delete_own" on public.replan_state for delete
  to authenticated using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.replan_state to authenticated;
