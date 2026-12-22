-- grocery_spend: owner-scoped, append-only ledger of ACTUAL grocery spending.
-- Deliberately independent of meal-plan versions: there is NO plan_id or plan foreign
-- key, so measured out-of-pocket spend is never coupled to a projected purchase cost or
-- to which plan version happened to be active. Projected purchase costs live only in the
-- plan tables (plan_entries.projected_savings, meal_plans.estimated_savings); this table
-- holds measured dollars only, mirroring the measured-vs-projected separation that keeps
-- consumption_events apart from plan estimates.
--
-- period_anchor fixes the budget period this spend is attributed to: the first day of the
-- weekly or monthly window (a stored date, not recomputed from "now"), so historical spend
-- stays attributed to its original period even if the current date moves. budget_period
-- records which cadence that anchor represents.
--
-- external_ref is an optional caller-supplied idempotency key (e.g. a receipt id). A partial
-- unique index enforces at-most-once per (owner, external_ref) when provided, so a retried
-- "record this receipt" call cannot double-count actual spend. NULL external_ref is allowed
-- and unconstrained (ad hoc entries).
--
-- Append-only: only SELECT and INSERT are granted, and INSERT is revoked from authenticated
-- immediately below so the sole write path is record_grocery_spend (migration 11), matching
-- the record_consumption pattern. No UPDATE/DELETE policies exist, so recorded spend cannot be
-- edited or erased through the Data API; account deletion still cascades via owner_id.
create table public.grocery_spend (
  id             bigint generated always as identity primary key,
  owner_id       text not null default auth.uid() references auth."user"(id) on delete cascade,
  amount         numeric(10,2) not null check (amount >= 0),
  budget_period  text not null check (budget_period in ('weekly', 'monthly')),
  period_anchor  date not null,
  spent_at       timestamptz not null default now(),
  external_ref   text,
  note           text
);

create index grocery_spend_owner_idx on public.grocery_spend (owner_id);
create index grocery_spend_owner_anchor_idx on public.grocery_spend (owner_id, period_anchor);
create index grocery_spend_owner_spent_idx on public.grocery_spend (owner_id, spent_at);
create unique index grocery_spend_owner_id_key on public.grocery_spend (owner_id, id);
-- idempotency: at most one row per (owner, external_ref) when a ref is supplied
create unique index grocery_spend_owner_extref_key on public.grocery_spend (owner_id, external_ref)
  where external_ref is not null;

alter table public.grocery_spend enable row level security;

create policy "grocery_spend_select_own" on public.grocery_spend for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "grocery_spend_insert_own" on public.grocery_spend for insert
  to authenticated with check ((select auth.uid()) = owner_id);

-- SELECT stays granted; INSERT is revoked so the only sanctioned write path is the
-- hardened record_grocery_spend RPC added in the next migration.
grant select, insert on public.grocery_spend to authenticated;
revoke insert on public.grocery_spend from authenticated;
