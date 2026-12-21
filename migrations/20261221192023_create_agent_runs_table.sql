-- agent_runs: persisted audit trail of engine runs. input_state is what the planner saw,
-- rationale is the engine-generated structured explanation; token_usage stays empty unless
-- the optional Bedrock enhancement is later enabled. The table is append-only (SELECT/INSERT
-- only), and its plan foreign key is ON DELETE RESTRICT, so deleting a meal plan cannot
-- erase agent history; account deletion still cascades via owner_id.
create table public.agent_runs (
  id             bigint generated always as identity primary key,
  owner_id       text not null default auth.uid() references auth."user"(id) on delete cascade,
  plan_id        bigint not null,
  input_state    jsonb not null check (jsonb_typeof(input_state) = 'object'),
  rationale      text not null,
  token_usage    jsonb default '{}'::jsonb check (token_usage is null or jsonb_typeof(token_usage) = 'object'),
  created_at     timestamptz not null default now(),
  constraint agent_runs_plan_fk foreign key (owner_id, plan_id)
    references public.meal_plans (owner_id, id) on delete restrict
);

create index agent_runs_owner_idx on public.agent_runs (owner_id);
create index agent_runs_owner_plan_idx on public.agent_runs (owner_id, plan_id);
create unique index agent_runs_owner_id_key on public.agent_runs (owner_id, id);

alter table public.agent_runs enable row level security;

create policy "agent_runs_select_own" on public.agent_runs for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "agent_runs_insert_own" on public.agent_runs for insert
  to authenticated with check ((select auth.uid()) = owner_id);

grant select, insert on public.agent_runs to authenticated;
