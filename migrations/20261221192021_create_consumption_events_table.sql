-- consumption_events: the measured-outcome fact table. Append-only: only SELECT and INSERT
-- grants and policies exist, so recorded history cannot be edited or deleted through the
-- Data API, and inventory items with events cannot be deleted (on delete restrict).
create table public.consumption_events (
  id                   bigint generated always as identity primary key,
  owner_id             text not null default auth.uid() references auth."user"(id) on delete cascade,
  inventory_item_id    bigint not null,
  event_type           text not null check (event_type in ('used', 'expired', 'discarded')),
  quantity             numeric(10,3) not null check (quantity > 0),
  unit                 text not null check (unit in ('g', 'kg', 'ml', 'l', 'tsp', 'tbsp',
                                             'cup', 'piece', 'slice', 'can', 'bunch', 'oz', 'lb')),
  value                numeric(10,2) not null default 0 check (value >= 0),
  occurred_at          timestamptz not null default now(),
  note                 text,
  constraint consumption_events_item_fk foreign key (owner_id, inventory_item_id)
    references public.inventory_items (owner_id, id) on delete restrict
);

create index consumption_events_owner_idx on public.consumption_events (owner_id);
create index consumption_events_owner_occurred_idx on public.consumption_events (owner_id, occurred_at);
create index consumption_events_owner_item_idx on public.consumption_events (owner_id, inventory_item_id);
create unique index consumption_events_owner_id_key on public.consumption_events (owner_id, id);

alter table public.consumption_events enable row level security;

create policy "consumption_events_select_own" on public.consumption_events for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "consumption_events_insert_own" on public.consumption_events for insert
  to authenticated with check ((select auth.uid()) = owner_id);

grant select, insert on public.consumption_events to authenticated;

-- record_consumption: the only sanctioned write path for outcomes. It decrements the caller's
-- inventory row and inserts the consumption event in one transaction, so a failure rolls both
-- back and double counting cannot leave a partial state: the UPDATE succeeds only when the row
-- is owned by the caller and still holds at least the requested quantity, and the INSERT's own
-- checks (quantity > 0, canonical unit, valid event_type) run inside the same transaction.
-- The function is an invoker-rights function (no SECURITY DEFINER): RLS policies on both tables
-- apply to the calling user, and only authenticated is granted execute.
create function public.record_consumption(
  p_item_id    bigint,
  p_event_type text,
  p_quantity   numeric,
  p_unit       text,
  p_value      numeric,
  p_note       text
)
returns table (event_id bigint, remaining_quantity numeric)
language plpgsql
set search_path = ''
as $func$
declare
  v_remaining numeric;
  v_event_id  bigint;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'consumption quantity must be strictly positive';
  end if;

  update public.inventory_items
     set quantity   = quantity - p_quantity,
         updated_at = now()
   where id = p_item_id
     and owner_id = (select auth.uid())
     and quantity >= p_quantity
  returning quantity into v_remaining;

  if not found then
    raise exception 'inventory item not found, not owned by caller, or insufficient quantity';
  end if;

  insert into public.consumption_events
    (inventory_item_id, event_type, quantity, unit, value, note)
  values
    (p_item_id, p_event_type, p_quantity, p_unit, coalesce(p_value, 0), p_note)
  returning id into v_event_id;

  return query select v_event_id, v_remaining;
end;
$func$;

grant execute on function public.record_consumption(bigint, text, numeric, text, numeric, text)
  to authenticated;
