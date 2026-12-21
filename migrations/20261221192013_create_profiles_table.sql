-- profiles: one budget/constraint profile per user.
create table public.profiles (
  id                   bigint generated always as identity primary key,
  owner_id             text not null default auth.uid() references auth."user"(id) on delete cascade,
  budget_amount        numeric(10,2) not null check (budget_amount >= 0),
  budget_period        text not null check (budget_period in ('weekly', 'monthly')),
  household_size       int not null check (household_size >= 1),
  dietary_constraints  jsonb not null default '[]'::jsonb check (jsonb_typeof(dietary_constraints) = 'array'),
  updated_at           timestamptz not null default now()
);

create unique index profiles_owner_key on public.profiles (owner_id);

alter table public.profiles enable row level security;

create policy "profiles_select_own" on public.profiles for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "profiles_insert_own" on public.profiles for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "profiles_update_own" on public.profiles for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "profiles_delete_own" on public.profiles for delete
  to authenticated using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.profiles to authenticated;
