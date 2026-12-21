-- meal_plans: versioned plans; estimated impact lives here only, never in consumption events.
-- A partial unique index enforces at most one 'active' plan per user: archiving the old plan
-- (setting status to 'archived'/'stale') is required before a new one can become active.
create table public.meal_plans (
  id                  bigint generated always as identity primary key,
  owner_id            text not null default auth.uid() references auth."user"(id) on delete cascade,
  version             int not null check (version >= 1),
  status              text not null default 'active' check (status in ('active', 'stale', 'archived')),
  budget_cap          numeric(10,2) not null check (budget_cap >= 0),
  estimated_savings   numeric(10,2) not null default 0 check (estimated_savings >= 0),
  trigger_reason      text,
  created_at          timestamptz not null default now()
);

create index meal_plans_owner_idx on public.meal_plans (owner_id);
create unique index meal_plans_owner_version_key on public.meal_plans (owner_id, version);
create unique index meal_plans_one_active on public.meal_plans (owner_id) where (status = 'active');
create unique index meal_plans_owner_id_key on public.meal_plans (owner_id, id);

alter table public.meal_plans enable row level security;

create policy "meal_plans_select_own" on public.meal_plans for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "meal_plans_insert_own" on public.meal_plans for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "meal_plans_update_own" on public.meal_plans for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "meal_plans_delete_own" on public.meal_plans for delete
  to authenticated using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.meal_plans to authenticated;
