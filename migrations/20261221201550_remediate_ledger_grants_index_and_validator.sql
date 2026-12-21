-- remediate ledger grants index and validator
-- 1) CHECK-constraint validator: the inserting role executes the function, so
--    authenticated needs EXECUTE (and PUBLIC/anon must not have it).
-- 2) covering index for plan_entries_recipe_fk flagged by db lint.
-- 3) the ledger write path becomes the only write path: column-level UPDATE grants
--    on inventory_items omit quantity and unit (unit is immutable once recorded;
--    consumption_events keep their own unit snapshot), and INSERT on
--    consumption_events is revoked from authenticated so events can only be
--    created by record_consumption.
-- 4) record_consumption is SECURITY DEFINER so the revoked table privileges do not
--    break it. Hardening: empty search_path with schema-qualified names, explicit
--    auth.uid() ownership checks in the guarded UPDATE and the INSERT values,
--    exact-unit match on the decremented row, early NULL/finite/decimal-scale
--    validation matching numeric(10,3) quantity and numeric(10,2) money, execution
--    restricted to authenticated (revoked from PUBLIC and anon), and it returns
--    only the caller's own event id and remaining quantity.

grant execute on function public.recipe_ingredients_valid(jsonb) to authenticated;
revoke execute on function public.recipe_ingredients_valid(jsonb) from public, anon;

create index plan_entries_owner_recipe_idx on public.plan_entries (owner_id, recipe_id);

revoke update on public.inventory_items from authenticated;
grant update (name, cost, purchased_at, expires_on, storage, perishability_hint, updated_at)
  on public.inventory_items to authenticated;

revoke insert on public.consumption_events from authenticated;

create or replace function public.record_consumption(
  p_item_id    bigint,
  p_event_type text,
  p_quantity   numeric,
  p_unit       text,
  p_value      numeric,
  p_note       text
)
returns table (event_id bigint, remaining_quantity numeric)
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid       text;
  v_remaining numeric;
  v_event_id  bigint;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'record_consumption requires an authenticated user';
  end if;

  if p_event_type is null or p_event_type not in ('used', 'expired', 'discarded') then
    raise exception 'invalid event type';
  end if;
  if p_unit is null or p_unit not in ('g', 'kg', 'ml', 'l', 'tsp', 'tbsp', 'cup', 'piece', 'slice', 'can', 'bunch', 'oz', 'lb') then
    raise exception 'invalid unit';
  end if;
  if p_quantity is null or p_quantity <= 0 or p_quantity::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception 'consumption quantity must be a finite, strictly positive number';
  end if;
  if round(p_quantity, 3) <> p_quantity then
    raise exception 'consumption quantity must not exceed three decimal places';
  end if;
  if p_value is not null and (p_value < 0 or p_value::text in ('NaN', 'Infinity', '-Infinity')) then
    raise exception 'invalid value';
  end if;
  if p_value is not null and round(p_value, 2) <> p_value then
    raise exception 'value must not exceed two decimal places';
  end if;

  update public.inventory_items
     set quantity   = quantity - p_quantity,
         updated_at = now()
   where id = p_item_id
     and owner_id = v_uid
     and quantity >= p_quantity
     and unit = p_unit
  returning quantity into v_remaining;

  if not found then
    raise exception 'inventory item not found, not owned by caller, insufficient quantity, or unit mismatch';
  end if;

  insert into public.consumption_events
    (owner_id, inventory_item_id, event_type, quantity, unit, value, note)
  values
    (v_uid, p_item_id, p_event_type, p_quantity, p_unit, coalesce(p_value, 0), p_note)
  returning id into v_event_id;

  return query select v_event_id, v_remaining;
end;
$func$;

revoke all on function public.record_consumption(bigint, text, numeric, text, numeric, text) from public, anon;
grant execute on function public.record_consumption(bigint, text, numeric, text, numeric, text)
  to authenticated;
