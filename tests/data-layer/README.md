# Data-layer Data-API tests (Phase 4.4.2)

Functional tests for the schema additions in migrations
`20261222173315`–`20261222173952`: the `replan_state` table, the `grocery_spend`
ledger, and the `confirm_plan` / `record_grocery_spend` RPCs.

These run against the **local** Amplify Gen 3 stack only, over the Data API, as
real signed-in synthetic users so that row-level security applies (the admin SQL
login bypasses RLS and is not used for functional assertions).

## Setup

Start the local stack, then create the two synthetic users the tests sign in as:

```sh
export PATH="$HOME/.local/bin:$PATH"
printf %s 'Test-Pass-442a!' | aws amplifygen3 local backend user create --email p442a@test.local --name AliceA
printf %s 'Test-Pass-442b!' | aws amplifygen3 local backend user create --email p442b@test.local --name BobB
```

`data-layer.test.mjs` assumes a clean database (each run inserts plan/recipe
fixtures). Start from a fresh state with:

```sh
aws amplifygen3 local reset --yes   # drops data + auth users, replays migrations
# then recreate the users above
```

## Run

From the repository root (so `node_modules` resolves):

```sh
node tests/data-layer/data-layer.test.mjs          # confirm_plan, grocery_spend, replan_state
node tests/data-layer/consumption-dedup.test.mjs   # record_consumption no-double-deduct
node tests/data-layer/app-services.test.mjs        # src/lib/app services end-to-end
node tests/data-layer/replan-integration.test.mjs  # adaptive replan, events, periods, isolation
node tests/data-layer/screens-integration.test.mjs # dashboard/inventory/settings services
node tests/data-layer/planner-integration.test.mjs # planner: catalog, completion, replan accept (self-cleaning)
```

Each script prints `PASS`/`FAIL` per assertion and exits non-zero on any failure.

`app-services.test.mjs` (Phase 4.4.3) exercises the server-only service layer in
`src/lib/app/` against the local stack. It builds an `AppContext` from a real
signed-in JWT (via `webTokenProvider`) exactly as `src/lib/app/context.ts` does,
so the services run under the signed-in user's RLS scope. The two synthetic
users it uses are `p443a@test.local` / `p443b@test.local`:

```sh
printf %s 'Test-Pass-443a!' | aws amplifygen3 local backend user create --email p443a@test.local --name UserA
printf %s 'Test-Pass-443b!' | aws amplifygen3 local backend user create --email p443b@test.local --name UserB
```

`replan-integration.test.mjs` (Phase 4.4.4) covers the adaptive replan service:
actual consumption followed by replanning with no double deduction, state
persistence across separate requests, duplicate/stale event rejection, fixed
budget-period enforcement, cross-user isolation and unauthenticated rejection,
tampered/stale proposal rejection, unknown-price and unknown-spending behaviour,
and read-only proposal generation. Its users are `p444a@test.local` /
`p444b@test.local` (passwords `Test-Pass-444a!` / `Test-Pass-444b!`).

`data-layer.test.mjs`, `app-services.test.mjs`, and `replan-integration.test.mjs`
each assume a **clean database** per run (they insert fixtures and record
once-only spend/plan versions). Re-running without `aws amplifygen3 local reset
--yes` collides on unique indexes (plan version, spend external_ref) and on
already-active plans.

The pure, SDK-free service logic (validation, period math, mapping, metrics) has
its own unit tests at `src/lib/app/app.test.mts`, run with the engine suites:

```sh
node --test src/lib/app/app.test.mts
```

## Teardown

```sh
aws amplifygen3 local backend user delete --email p442a@test.local --yes
aws amplifygen3 local backend user delete --email p442b@test.local --yes
```

## Notes

- The local stack surfaces PL/pgSQL `RAISE` as either a PostgREST error body
  (`P0001`) or `res.error`; the tests classify rejection by `res.error`, not by
  HTTP status (see `docs/database-testing.md`).
- These assertions must be re-run against a preview environment before any
  production deployment; policy behaviour is only verified locally here.
