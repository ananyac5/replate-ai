# Application Services — Phase 4.4.3

The server-only application service layer in `src/lib/app/` bridges the Amplify
Gen 3 Data API and the Adaptive Food Rescue Engine, under the signed-in user's
row-level security scope. It reuses the existing twelve migrations, nine tables,
hardened RPCs, and the unchanged engine. No new dependencies, no schema changes,
no cloud deployment.

## Authentication and ownership model

`context.ts` is the single authentication boundary and the only module that
imports `server-only`. `getAppContext()`:

1. Reads the signed-in user from the **incoming request's** session cookie via
   `createServerAuth`. The user id and the access-token JWT come only from that
   server-validated session — never from any client-supplied value.
2. Mints a Data-API client whose `webTokenProvider` returns that JWT, so every
   `.from(...)` / `.rpc(...)` call carries the user's bearer token and Postgres
   RLS applies as that user.

Consequences, by design:

- Services never send an `owner_id`. Inserts rely on the column default
  `auth.uid()`; reads, updates, and deletes are RLS-scoped to the caller.
- A client cannot supply an owner id or an authoritative state and have it
  trusted: identity is the session, and stored replan state is read from and
  written to the owner's own RLS-scoped row only.
- Returns `null` when the backend is unconfigured or no live session exists, so
  protected routes treat that as unauthenticated rather than crashing.

The leaf services (`profile`, `inventory`, `planning`, `consumption`, `spend`)
do not import `server-only`; they take an `AppContext` and never construct a
client themselves, so they are reachable only through `getAppContext()` on the
server and remain unit-testable with an injected client. The barrel (`index.ts`)
re-exports `getAppContext` from `context.ts`, so importing the service layer from
a client component still trips the `server-only` guard. This is a structural
convention, not a per-file compiler guarantee (see Limitations).

## Capabilities

| # | Service | Module | Notes |
|---|---|---|---|
| 1 | Profile get / validated upsert | `profile.ts` | one row per user; dietary tags normalized and de-duplicated; validation before any write |
| 2 | Inventory CRUD | `inventory.ts` | canonical unit + quantity-scale validation; `quantity`/`unit` are **not** updatable here (they move only through `record_consumption`) |
| 3 | Fixed budget-period calculation | `period.ts` | pure, from a persisted anchor; windows are whole-period, non-overlapping; no `now()` in the pure logic |
| 4 | DB → engine mapping | `mapping.ts` | profile, recipes (soft-delete filtered; conflict/compat tags), inventory → urgency → confirmed batches; quantities taken net (never double-counted) |
| 5 | Read-only plan generation | `planning.ts` | runs the optimizer; persists nothing to `meal_plans`, `plan_entries`, or `replan_state`; returns a `basis` fingerprint |
| 6 | Atomic plan confirmation | `planning.ts` | re-checks the basis (change detection), then the `confirm_plan` RPC enforces stale-version and duplicate-confirmation rejection in one transaction |
| 7 | Authoritative-state get / persist | `planning.ts` | round-trips snapshot version, processed-event fingerprints + ids, skipped slots, and budget/dietary ordering metadata; one row per user |
| 8 | Consumption recording | `consumption.ts` | wraps `record_consumption`; one call = one decrement; over-consumption and non-canonical input rejected |
| 9 | Actual grocery spend | `spend.ts` | wraps `record_grocery_spend`; idempotent on `external_ref`; window sums in integer cents; independent of projected spend and plan versions |
| 10 | Measured vs projected contracts | `metrics.ts` | distinct types; neither is derived from the other |

Errors use a discriminated `Result<T>` (`errors.ts`): `unauthenticated`,
`validation` (with field map), `not_found`, `conflict` (stale version /
duplicate / constraint), and `backend`.

## Verified results

All tests ran locally against the Amplify Gen 3 local stack; no cloud
deployment, no Bedrock. Synthetic users were deleted afterward.

- **Pure unit tests** (`src/lib/app/app.test.mts`, run with `node --test`): 16
  pass — validation guards, fixed budget-period math (inclusive start / exclusive
  end, whole-period anchoring), and the DB→engine mapping (ingredient parsing,
  conflict/compat tags, soft-delete filtering, undated-item exclusion, net
  quantities).
- **Service integration tests** (`tests/data-layer/app-services.test.mjs`, as
  signed-in synthetic users over the Data API): 45 pass — profile
  validation/upsert-in-place/cross-user isolation; inventory create, metadata
  update, and refusal of quantity/unit changes; consumption record-once /
  over-consume rejected / non-canonical rejected; spend record / idempotent
  duplicate / fixed-window sum excluding duplicates / `>2dp` rejected;
  read-only proposal writing zero rows to the three plan tables; confirmation
  change-detection (`stale_basis`), stale-version and duplicate rejection, and
  atomic success; authoritative-state round-trip and cross-user isolation.
- **Engine regressions**: 162 pass, unchanged.
- `npx tsc --noEmit`, `npx eslint src`, and `npm run build` all succeed.

## Limitations and outstanding integration work (carried into Phase 4.4.4)

- **Full replan service wiring is not implemented.** This phase provides
  authoritative-state `get`/`persist` and read-only plan generation, but no
  service entry point yet calls the engine's `replan()` with the stored prior
  state and a batch of events, nor persists the resulting `authoritativeState`
  as part of an accepted replan. Wiring `replan()` end to end — build events,
  load prior state, run the engine, persist the new state against the plan — is
  Phase 4.4.4 work.
- **Pricing is a fallback, not a price book.** There is no dedicated price-book
  table. `mapping.ts` derives prices from recipe `cost_per_serving` and accepts
  caller-supplied `PriceBook` entries; an unknown price for a *required* purchase
  makes that fill confirmation-required in the engine (never silently zero), so a
  sparse price book is safe but incomplete. A real price book is future work.
- **`server-only` boundary is structural, not per-file.** Only `context.ts`
  carries `import 'server-only'`; the leaf services rely on being reachable only
  through an `AppContext` (and the barrel re-exporting `getAppContext`) to stay
  off the client bundle. If a future caller imports a leaf module directly
  without going through the barrel or the context, the guard would not fire on
  that file. Keep the barrel as the entry point.
- **Possible confirmation concurrency gap.** `confirmPlan` does change detection
  as a read (`currentBasis`) and then calls `confirm_plan`. Between the read and
  the RPC, another request could change the inventory/profile/active plan. The
  RPC still protects the hard invariants atomically (it re-checks the version
  under a `FOR UPDATE` row lock and rejects stale versions and duplicates, so a
  concurrent confirmation cannot produce two active plans or a partial write),
  but the application-level **basis** check is not part of that transaction, so a
  change that lands in that window would be caught only by the version check, not
  by the basis comparison. This is acceptable for the single-user MVP; closing it
  fully (e.g. carrying a basis token into the RPC, or an optimistic token column)
  is noted for a later hardening pass.
- **Local-only, fresh-DB tests.** The integration suites assume a reset database
  per run (they insert fixtures and record once-only spend/plan versions) and
  verify against the local stack; behavior must be re-verified in a preview
  environment before production. See `tests/data-layer/README.md`.
- **Not wired to any route.** The services are server-only code; no dashboard,
  inventory, or settings screen calls them yet (UI is a later phase), so the
  application's route set is unchanged.
