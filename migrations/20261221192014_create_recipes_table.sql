-- recipes: per-user rows (seed recipes are copied into each user's rows), so RLS stays uniform.
-- deleted_at is the soft-delete marker: removal sets it instead of deleting the row, which keeps
-- historical plan_entries pointing at the recipe they were planned from. The plan_entries foreign
-- key is ON DELETE RESTRICT, so even a hard delete cannot orphan plan history.
create function public.recipe_ingredients_valid(p jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $func$
declare
  e jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'array' then
    return false;
  end if;
  for e in select jsonb_array_elements(p) loop
    if jsonb_typeof(e) <> 'object'
       or not (e ? 'name') or not (e ? 'quantity') or not (e ? 'unit')
       or coalesce(char_length(e->>'name'), 0) = 0
       or (e->>'quantity') !~ '^[0-9]+(\.[0-9]+)?$'
       or (e->>'quantity')::numeric <= 0
       or (e->>'unit') not in ('g','kg','ml','l','tsp','tbsp','cup','piece','slice','can','bunch','oz','lb')
    then
      return false;
    end if;
  end loop;
  return true;
end;
$func$;

create table public.recipes (
  id                 bigint generated always as identity primary key,
  owner_id           text not null default auth.uid() references auth."user"(id) on delete cascade,
  title              text not null check (char_length(title) > 0),
  ingredients        jsonb not null check (public.recipe_ingredients_valid(ingredients)),
  cost_per_serving   numeric(10,2) not null check (cost_per_serving >= 0),
  prep_minutes       int not null check (prep_minutes >= 0),
  tags               jsonb not null default '[]'::jsonb check (jsonb_typeof(tags) = 'array'),
  source             text not null default 'user' check (source in ('seed', 'user')),
  created_at         timestamptz not null default now(),
  deleted_at         timestamptz
);

create index recipes_owner_idx on public.recipes (owner_id);
-- composite-FK target: lets child tables reference (owner_id, id) so a row can only
-- point at another row belonging to the same user.
create unique index recipes_owner_id_key on public.recipes (owner_id, id);

alter table public.recipes enable row level security;

create policy "recipes_select_own" on public.recipes for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "recipes_insert_own" on public.recipes for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "recipes_update_own" on public.recipes for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "recipes_delete_own" on public.recipes for delete
  to authenticated using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.recipes to authenticated;
