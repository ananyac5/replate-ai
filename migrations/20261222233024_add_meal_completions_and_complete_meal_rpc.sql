-- Durable meal completion + atomic consumption recording.
--
-- meal_completions records that the meal in a given plan SLOT (identified by its
-- DATE) was cooked. The idempotency key is (owner_id, plan_date) — NOT plan_id —
-- so completion identity survives replanning and plan-version changes: a meal
-- cooked on a date stays completed even after the plan is revised into a new
-- version, and it can never be recorded (and deducted) a second time under the
-- newer version. owner_id is recorded for scoping; plan_id and recipe_id capture
-- which version/recipe it was cooked against (informational, not the identity).
create table public.meal_completions (
  id             bigint generated always as identity primary key,
  owner_id       text not null default auth.uid() references auth."user"(id) on delete cascade,
  plan_id        bigint not null,
  plan_date      date not null,
  recipe_id      bigint not null,
  completed_at   timestamptz not null default now(),
  constraint meal_completions_plan_fk foreign key (owner_id, plan_id)
    references public.meal_plans (owner_id, id) on delete restrict,
  constraint meal_completions_recipe_fk foreign key (owner_id, recipe_id)
    references public.recipes (owner_id, id) on delete restrict
);

-- Identity is per owner + slot date (stable across plan versions).
create unique index meal_completions_owner_date_key on public.meal_completions (owner_id, plan_date);
create index meal_completions_owner_idx on public.meal_completions (owner_id);
create index meal_completions_owner_plan_idx on public.meal_completions (owner_id, plan_id);

alter table public.meal_completions enable row level security;

create policy "meal_completions_select_own" on public.meal_completions for select
  to authenticated using ((select auth.uid()) = owner_id);
-- SELECT only to authenticated; the row is created only by complete_meal (INSERT
-- is granted then revoked, like consumption_events), so a completion and its
-- inventory deductions can only be created together by the RPC.
grant select, insert on public.meal_completions to authenticated;
revoke insert on public.meal_completions from authenticated;

-- complete_meal: atomically record a meal's completion AND its inventory
-- consumption in ONE transaction, idempotently and concurrency-safe.
--
-- Safeguards enforced here (an authenticated caller is NOT trusted on the basis
-- that the app computed the payload):
--   * Ownership + plan validity: the plan must be the caller's ACTIVE plan, and
--     (plan_date, recipe_id) must be an actual assigned slot of that active plan
--     (checked against plan_entries). This rejects a forged slot/recipe.
--   * Idempotency: per-owner-per-date advisory lock serializes concurrent and
--     repeated completion of the same slot; INSERT ... ON CONFLICT (owner_id,
--     plan_date) DO NOTHING means a second completion of that date is a no-op.
--     Consumption is applied ONLY when the completion row was newly inserted, so
--     repeated/concurrent "mark cooked" deducts inventory EXACTLY once.
--   * Consumption reuses the same guarded decrement contract as
--     record_consumption: owner-scoped, exact-unit match, sufficient quantity,
--     canonical unit, finite positive 3-dp quantity. A bad line raises and rolls
--     back the whole call (completion + every decrement).
--   * Grocery spending is untouched: completion records no spend.
create or replace function public.complete_meal(
  p_plan_id       bigint,
  p_plan_date     date,
  p_recipe_id     bigint,
  p_consumptions  jsonb
)
returns table (out_completion_id bigint, out_already_completed boolean, out_events_recorded int)
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid         text;
  v_active_id   bigint;
  v_slot_recipe bigint;
  v_completion  bigint;
  v_inserted    boolean := false;
  v_events      int := 0;
  v_c           jsonb;
  v_item        bigint;
  v_qty         numeric;
  v_unit        text;
  v_remaining   numeric;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'complete_meal requires an authenticated user';
  end if;
  if p_plan_id is null or p_plan_date is null or p_recipe_id is null then
    raise exception 'plan id, plan date, and recipe id are required';
  end if;
  if p_consumptions is null or jsonb_typeof(p_consumptions) <> 'array' then
    raise exception 'consumptions must be a json array';
  end if;

  -- The plan must be the caller's ACTIVE plan.
  select mp.id into v_active_id
    from public.meal_plans mp
   where mp.id = p_plan_id and mp.owner_id = v_uid and mp.status = 'active';
  if not found then
    raise exception 'plan is not the caller''s active plan';
  end if;

  -- (plan_date, recipe_id) must be an assigned slot of that active plan.
  select pe.recipe_id into v_slot_recipe
    from public.plan_entries pe
   where pe.owner_id = v_uid and pe.plan_id = p_plan_id and pe.plan_date = p_plan_date;
  if not found then
    raise exception 'no meal is scheduled on % in the active plan', p_plan_date;
  end if;
  if v_slot_recipe <> p_recipe_id then
    raise exception 'recipe does not match the meal assigned on %', p_plan_date;
  end if;

  -- Serialize concurrent/repeated completion of THIS owner's THIS date.
  perform pg_advisory_xact_lock(hashtext(v_uid || ':complete:' || p_plan_date::text));

  -- Idempotent completion: insert once per (owner, date).
  insert into public.meal_completions (owner_id, plan_id, plan_date, recipe_id)
  values (v_uid, p_plan_id, p_plan_date, p_recipe_id)
  on conflict (owner_id, plan_date) do nothing
  returning id into v_completion;

  if v_completion is not null then
    v_inserted := true;
  else
    -- Already completed for this date: do NOT deduct anything again.
    select id into v_completion from public.meal_completions
     where owner_id = v_uid and plan_date = p_plan_date;
    return query select v_completion, true, 0;
    return;
  end if;

  -- First completion: apply each consumption, exactly once, in this transaction.
  for v_c in select * from jsonb_array_elements(p_consumptions)
  loop
    if jsonb_typeof(v_c) <> 'object' then
      raise exception 'each consumption must be a json object';
    end if;
    v_item := (v_c->>'item_id')::bigint;
    v_qty  := (v_c->>'quantity')::numeric;
    v_unit := v_c->>'unit';

    if v_item is null then
      raise exception 'consumption item_id is required';
    end if;
    if v_unit is null or v_unit not in ('g','kg','ml','l','tsp','tbsp','cup','piece','slice','can','bunch','oz','lb') then
      raise exception 'invalid unit';
    end if;
    if v_qty is null or v_qty <= 0 or v_qty::text in ('NaN','Infinity','-Infinity') then
      raise exception 'consumption quantity must be a finite, strictly positive number';
    end if;
    if round(v_qty, 3) <> v_qty then
      raise exception 'consumption quantity must not exceed three decimal places';
    end if;

    -- Same guarded decrement as record_consumption: owner-scoped, exact unit,
    -- sufficient quantity.
    update public.inventory_items
       set quantity = quantity - v_qty,
           updated_at = now()
     where id = v_item
       and owner_id = v_uid
       and quantity >= v_qty
       and unit = v_unit
    returning quantity into v_remaining;
    if not found then
      raise exception 'inventory item % not found, not owned, insufficient quantity, or unit mismatch', v_item;
    end if;

    insert into public.consumption_events
      (owner_id, inventory_item_id, event_type, quantity, unit, value, note)
    values
      (v_uid, v_item, 'used', v_qty, v_unit, 0, 'meal completion');
    v_events := v_events + 1;
  end loop;

  return query select v_completion, false, v_events;
end;
$func$;

revoke all on function public.complete_meal(bigint, date, bigint, jsonb) from public, anon;
grant execute on function public.complete_meal(bigint, date, bigint, jsonb) to authenticated;
