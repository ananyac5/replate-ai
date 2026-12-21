-- inventory_items: quantities and units are standardized columns, not free text. Quantity may
-- reach zero (a fully consumed item stays as a row so consumption history keeps its reference);
-- consumption event quantities are strictly positive by their own check.
create table public.inventory_items (
  id                   bigint generated always as identity primary key,
  owner_id             text not null default auth.uid() references auth."user"(id) on delete cascade,
  name                 text not null check (char_length(name) > 0),
  quantity             numeric(10,3) not null check (quantity >= 0),
  unit                 text not null check (unit in ('g', 'kg', 'ml', 'l', 'tsp', 'tbsp',
                                             'cup', 'piece', 'slice', 'can', 'bunch', 'oz', 'lb')),
  cost                 numeric(10,2) not null default 0 check (cost >= 0),
  purchased_at         date,
  expires_on           date,
  storage              text not null default 'pantry' check (storage in ('pantry', 'refrigerator', 'freezer')),
  perishability_hint   int not null default 1 check (perishability_hint between 0 and 3),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint inventory_dates_sane check (
    expires_on is null or purchased_at is null or expires_on >= purchased_at
  )
);

create index inventory_items_owner_idx on public.inventory_items (owner_id);
create index inventory_items_owner_expires_idx on public.inventory_items (owner_id, expires_on);
create unique index inventory_items_owner_id_key on public.inventory_items (owner_id, id);

alter table public.inventory_items enable row level security;

create policy "inventory_items_select_own" on public.inventory_items for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "inventory_items_insert_own" on public.inventory_items for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "inventory_items_update_own" on public.inventory_items for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "inventory_items_delete_own" on public.inventory_items for delete
  to authenticated using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.inventory_items to authenticated;
