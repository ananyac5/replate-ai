-- plan_entries: one meal slot per plan version. Composite foreign keys (owner_id, id)
-- make it impossible to attach an entry to another user's plan or recipe. Both foreign keys
-- are ON DELETE RESTRICT: removing a recipe or plan that history references is refused, so
-- historical plans and their entries survive; account deletion still cascades via owner_id.
create table public.plan_entries (
  id                   bigint generated always as identity primary key,
  owner_id             text not null default auth.uid() references auth."user"(id) on delete cascade,
  plan_id              bigint not null,
  plan_date            date not null,
  recipe_id            bigint not null,
  urgency_score        numeric(6,3) not null check (urgency_score >= 0),
  score_inputs         jsonb not null default '{}'::jsonb check (jsonb_typeof(score_inputs) = 'object'),
  projected_savings    numeric(10,2) not null default 0 check (projected_savings >= 0),
  constraint plan_entries_plan_fk foreign key (owner_id, plan_id)
    references public.meal_plans (owner_id, id) on delete restrict,
  constraint plan_entries_recipe_fk foreign key (owner_id, recipe_id)
    references public.recipes (owner_id, id) on delete restrict
);

create index plan_entries_owner_idx on public.plan_entries (owner_id);
create index plan_entries_owner_plan_idx on public.plan_entries (owner_id, plan_id);
create index plan_entries_owner_plan_date_idx on public.plan_entries (owner_id, plan_date);
create unique index plan_entries_owner_id_key on public.plan_entries (owner_id, id);

alter table public.plan_entries enable row level security;

create policy "plan_entries_select_own" on public.plan_entries for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "plan_entries_insert_own" on public.plan_entries for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "plan_entries_update_own" on public.plan_entries for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "plan_entries_delete_own" on public.plan_entries for delete
  to authenticated using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.plan_entries to authenticated;
