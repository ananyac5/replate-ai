# Application Services — Phase 4.4.3

The server-only application service layer in `src/lib/app/` bridges the Amplify
Gen 3 Data API and the Adaptive Food Rescue Engine, under the signed-in user's
row-level security scope. It builds on fifteen migrations and ten tables,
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
| 11 | Adaptive replan + accept | `planning.ts` | `replanActivePlan` previews (read-only); `acceptReplan` RECOMPUTES server-side from `ReplanOptions` and persists — never accepts client state; no double deduction; fixed window |
| 12 | Validated price book | `pricebook.ts` | explicitly identified entries only; never from recipe cost; unknown required-purchase price stays confirmation-required |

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
  signed-in synthetic users over the Data API): 45 pass at Phase 4.4.3 (now 40
  after the 4.4.4 hardening restructured two assertions — see the 4.4.4 verified
  results below) — profile
  validation/upsert-in-place/cross-user isolation; inventory create, metadata
  update, and refusal of quantity/unit changes; consumption record-once /
  over-consume rejected / non-canonical rejected; spend record / idempotent
  duplicate / fixed-window sum excluding duplicates / `>2dp` rejected;
  read-only proposal writing zero rows to the three plan tables; confirmation
  change-detection (`stale_basis`), stale-version and duplicate rejection, and
  atomic success; authoritative-state round-trip and cross-user isolation.
- **Engine regressions**: 162 pass, unchanged.
- `npx tsc --noEmit`, `npx eslint src`, and `npm run build` all succeed.

## Phase 4.4.4 — security and integration verification

The four outstanding items below were addressed. No schema change was made.

1. **Adaptive replan service (`replanActivePlan` / `acceptReplan`).** Runs the
   real `replan()` engine against the active plan, the persisted authoritative
   state, current database inventory, the owner's profile and recipes, and a
   validated price book, inside a fixed budget-period window from a persisted
   anchor. **Double deduction is prevented** by the single-channel model: the
   database quantity is the source of truth and `record_consumption` already
   decremented it atomically, so the snapshot is built from the net quantity and
   every `consumption_events` row is marked as an already-processed event (its DB
   id as `eventId`, with the engine's canonical consumption fingerprint). Because
   those ids are in `processedEvents` and the snapshot already reflects them, the
   engine never re-applies them — a replayed consumption is recognised and
   skipped. Proposal generation is read-only; `acceptReplan` persists the new
   authoritative state only when the caller accepts.

2. **Pricing guarantee preserved.** Purchase prices come only from a **validated
   price book** (`pricebook.ts`): entries must carry a non-empty ingredient name
   (resolved to the allocator's canonical key), a canonical unit, and a
   non-negative price with at most six decimals; invalid entries are rejected,
   not coerced. A recipe's `cost_per_serving` is never used as an ingredient
   purchase price (the engine does not read it for pricing, and the mapping no
   longer offers any path that would turn it into one). An unknown price for a
   required purchase stays confirmation-required (`priceShortage` returns null,
   never zero), verified end to end.

3. **Confirmation hardening (regenerate-and-match).** `confirmPlan` takes the
   exact proposal-generation options, **deterministically regenerates the plan
   server-side** from the authenticated context and current DB inputs, and
   requires the submitted entries to match the engine's proposed assignment
   (one entry per filled slot, same recipe per date, full coverage, no extras or
   duplicates). Because the engine enforces dietary, budget, inventory, expiry,
   and scheduling constraints during that regeneration, a valid-looking but
   altered or constraint-violating entry set is rejected (`altered_entries`), and
   the confirmed rows are written from the engine's decision rather than the
   client's numbers. There are no unrestricted hand-adjusted plans. A forged or
   stale basis is caught by the recomputed-basis comparison (`stale_basis`). No
   signing infrastructure was added. The residual transaction-level concurrency
   gap is unchanged and documented below.

   **No client-supplied authoritative state (`acceptReplan`).** `acceptReplan`
   takes only `ReplanOptions` (server-validated dates/anchor) — never an
   authoritative-state payload. It recomputes the replan server-side via the same
   `computeReplan` used by the read-only preview and persists the freshly
   computed state. `persistAuthoritativeState` is no longer exported from the
   service barrel, so there is no API surface through which a client could submit
   state. A replan's only write is the single owner-scoped `replan_state` upsert
   (it changes no `meal_plans`/`plan_entries` rows), so acceptance is one write
   with no multi-step partial-write risk; if a future replan must also mutate the
   plan, that has to move into one RPC transaction rather than ordered writes.

   **Freshness hash coverage.** The proposal basis now hashes every planning
   input: profile preferences, recipe **contents** (title, ingredients, tags,
   cost, soft-delete) not just ids, inventory (quantity/unit/expiry/purchase/
   storage/perishability), the actual grocery-spend ledger, the authoritative
   replan state (snapshot version + processed-event fingerprints + ordering
   ids), the period boundary, and the validated price-book inputs. A change to
   any of these invalidates a proposal at confirmation.

4. **Server-only boundaries strengthened.** Each authenticated leaf service
   (`profile`, `inventory`, `planning`, `consumption`, `spend`) now calls
   `assertServer()` (`server-guard.ts`) at module load, which throws if the
   module is evaluated in a browser (a real `window` + `document`). This
   complements the `server-only` import on `context.ts` with a Node-compatible
   runtime guard on the leaves, while the pure helpers (`validation`, `period`,
   `mapping`, `metrics`, `pricebook`, `errors`, `server-guard`) stay free of it
   and independently testable.

**Verified (Phase 4.4.4, after the code-only hardening):** pure unit tests 22
pass; integration suites `data-layer` (34), `consumption-dedup` (8),
`app-services` (40), and `replan-integration` (41) pass; engine regressions 162
pass; `tsc`, `eslint`, and the production build succeed. Synthetic users were
deleted afterward. (The `app-services` count dropped from 45 to 40 because the
redundant direct-`persistAuthoritativeState` round-trip assertions were replaced
by the `acceptReplan` path and the dedicated `replan-integration` suite.)

**Project-wide total (through Phase 4.6): 399 passing tests and assertions** —
162 engine unit/integration tests + 28 service-layer pure unit tests (190
`node:test` cases), plus 209 Data-API integration assertions (34 data-layer, 8
consumption-ledger, 41 application-service, 41 adaptive-replan, 22
screen-service, 63 planner). `tsc`, `eslint`, and the production build succeed.

**Project-wide total (through Phase 4.5): 331 passing tests and assertions** —
162 engine unit/integration tests + 24 service-layer pure unit tests (186
`node:test` cases), plus 145 Data-API integration assertions (34 data-layer, 8
consumption-ledger, 40 application-service, 41 adaptive-replan, 22
screen-service). `tsc`, `eslint`, and the production build succeed.

### Concurrency control and the documented freshness non-guarantee

**Decision (approved): no new migration, no `basis_token`, no triggers, no added
schema.** A token stored on `meal_plans` cannot be transactionally invalidated
by writes to the five input tables (`inventory_items`, `consumption_events`,
`grocery_spend`, `recipes`, `profiles`) without a trigger on each — more
complexity than the gap warrants — so that approach was dropped.

What is guaranteed, atomically: `confirm_plan` runs under a `FOR UPDATE` row lock
and, together with the `expected_version` check and the `one-active` partial
unique index, guarantees no two active plans, no stale-version confirmation, no
duplicate confirmation, and no partial write. **`meal_plans.version` is the
authoritative, transactional concurrency control.**

What is explicitly NOT guaranteed: the proposal-freshness comparison
(regenerate-and-match plus the all-inputs basis hash) runs as reads immediately
before the RPC, not inside its transaction. In the sub-millisecond window
between those reads and the RPC, a concurrent write to an input table could land
without being reflected in the comparison. The worst case is that a
very-slightly-stale but otherwise valid plan is confirmed; it can never corrupt
state, because every hard invariant above is enforced inside the transaction.
For the single-user MVP (one writer per account) this window is not reachable in
practice. Closing it transactionally would require re-deriving the basis inside
`confirm_plan` in SQL (a migration), deferred until the app becomes genuinely
multi-writer per account.

### Carried forward to Phase 4.6 (interactive replan acceptance)

Interactive replan acceptance (Phase 4.6) applies the revised plan entries **and**
the authoritative-state update **atomically** through the `accept_replan` RPC
(Migration 13) — a single transaction that promotes the replanned version, writes
its entries, and upserts `replan_state` together, with no ordered Data-API writes
and no partial-write window. This satisfied the precondition recorded here.

The best-effort proposal-freshness limitation above is preserved as-is: the code
does not assume concurrent input changes are impossible, and surfaces a
"regenerate before confirming" path when the basis no longer matches. It remains
a best-effort (not transaction-level) guarantee.

## Earlier limitations (Phase 4.4.3, now resolved or updated above)

- **Full replan service wiring** — resolved in 4.4.4 (`replanActivePlan` /
  `acceptReplan`; see above). A dedicated price-book *table* is still future
  work, but pricing now goes through a validated price book rather than a recipe
  cost fallback.
- **`server-only` boundary** — strengthened in 4.4.4 with `assertServer()` on
  every authenticated leaf service, in addition to `server-only` on `context.ts`.
  The barrel remains the intended entry point.
- **Confirmation concurrency gap** — unchanged at the transaction level by
  decision (no migration). `meal_plans.version` remains the atomic concurrency
  control; the proposal-freshness comparison is best-effort and NOT a
  transaction-level guarantee. See "Concurrency control and the documented
  freshness non-guarantee" above.
- **Local-only, fresh-DB tests.** The integration suites assume a reset database
  per run (they insert fixtures and record once-only spend/plan versions) and
  verify against the local stack; behavior must be re-verified in a preview
  environment before production. See `tests/data-layer/README.md`.
- **Wired to screens as of Phase 4.5.** The dashboard, inventory, and settings
  screens call these services from server components and Next.js server actions
  (`src/app/(app)/`). Reads use `getAppContext()` directly; mutations go through
  `'use server'` actions that authenticate, delegate to the services, and
  revalidate. The server-only services, the Data-API client, and the session JWT
  stay on the server. The meal planner remains unwired (a placeholder route)
  pending the planner phase.

## Phase 4.5 — authenticated screens

Three screens consume the service layer, with no new migration or dependency:

- **Dashboard** (`/dashboard`): reads only. Shows a greeting, the measured
  grocery spend and remaining budget for the fixed period (labelled *Measured*),
  ingredients to use soon from the urgency engine (labelled *Estimate*), an
  active-plan summary, and new-user empty states. It never calls plan
  generation/confirmation/replan, so it never creates or persists a plan.
- **Inventory** (`/inventory`): owner-scoped create, metadata edit, remove, and
  consumption recording. Quantity and unit are not editable (they change only
  through `record_consumption`); `removeInventoryItem` deletes within the owner's
  RLS scope and surfaces a conflict when consumption history exists
  (`ON DELETE RESTRICT`), preserving history. Search, storage filter, and urgency
  sort are client-side over the server-provided rows.
- **Settings** (`/settings`): validated budget, household size, dietary
  preferences, and budget-period choice through `upsertProfile`, and shows the
  current fixed budget-period boundaries.

Fixed budget-period anchors are derived (no stored column) from a constant
project origin plus the server's reference date via `anchor.ts` + the pure
`period.ts` window math. The engine's "monthly" is a 28-day period and is
labelled as such, not a calendar month.

Verified by the `screens-integration` suite (22 assertions: profile save/read +
anchor derivation, measured spend within the fixed window, inventory
create/edit/quantity-immutability, remove with and without history, cross-user
isolation, unauthenticated rejection) and by manual browser review on the local
stack.

## Phase 4.6 — intelligent meal planner

The planner (`/planner`) wires the engine to the UI end to end. Three additive
migrations were added (13–15; the twelve earlier ones are unchanged).

**Starter catalog (Migration 14, `ensure_starter_recipes` RPC).** A curated
16-recipe catalog (vegetarian, vegan, pescatarian, and other options; servings,
prep time, canonical-unit ingredients, dietary conflict/compat tags, and
estimated — not live — prices) is copied into the signed-in user's own rows
(`source='seed'`) on request. The RPC is `SECURITY DEFINER`, takes a per-owner
transaction-level advisory lock, seeds only when the user has zero seed recipes,
validates every recipe with the existing `recipe_ingredients_valid`, caps catalog
size, and never touches user-created recipes — so repeat and concurrent calls are
safe no-ops. The estimated price book is built through `buildValidatedPriceBook`;
unpriced ingredients stay confirmation-required (never free). Fresh canonical
forms (`tomato`, `spinach`, `milk`) are used so a realistic fridge is actually
matched and rescued — the engine never substitutes canned for fresh.

**Generate → review → confirm.** `generatePlanProposal` is read-only and persists
nothing. The optimizer is given the **remaining** budget (cap minus measured
spend for the fixed window), not the original cap. The proposal surfaces real
recipe detail, per-meal inventory allocations and purchase requirements, an
aggregated shopping list, all slots in date order (including unfilled, with an
honest reason that distinguishes a complete search from a bounded one), and
separate measured/projected budget figures. Confirmation deterministically
regenerates and matches (Phase 4.4.4).

**Adaptive replanning (Migration 13, `accept_replan` RPC).** A read-only preview
shows the diff before an explicit acceptance. Acceptance applies the revised plan
entries **and** the authoritative replan state in one transaction: the RPC
validates ownership, locks the plan row, rejects a stale active-plan version and
a non-advancing authoritative snapshot (so a concurrent acceptance cannot
overwrite newer state), and rejects a new assignment on a past date (locked
completed slots excepted). Measured spend for the fixed window is read from the
`grocery_spend` ledger and passed to `replan()` as the known other-spend, so the
remaining budget is known rather than "unknown"; an explicit caller value is
still honored, preserving the engine's genuine unknown-spend safeguard.

**Durable meal completion (Migration 15, `meal_completions` + `complete_meal`
RPC).** Completion and its inventory consumption are recorded together in one
transaction, keyed per owner and **slot date** (not plan id), so completion
identity survives replanning and plan-version changes and the same meal can never
be recorded — or deducted — twice. A per-owner-per-date advisory lock serializes
repeated and concurrent completion, so inventory is deducted **exactly once**.
Completed slots are preserved across replan (including meals cooked before their
scheduled date) by locking them in the engine; the UI shows a persistent "Cooked"
status and disables re-completion and skipping. Completion records **no** grocery
spending — spending stays independent.

Verified by the `planner-integration` suite (63 assertions), including the two
defects manual review surfaced: repeated/concurrent completion deducts inventory
exactly once; recorded spending feeds the replan remaining budget (no false
"unknown spend" / mass removal). Also covered: completion ownership/slot/recipe
validation and cross-user rejection, completed-slot preservation across replan
(incl. cooked-early), urgent-ingredient (expiring spinach/milk) prioritization,
and that an accepted revision matches the explicitly previewed assignment.

### Phase 4.6 limitations and outstanding checks

- **Historical duplicate-consumption evidence is preserved, not reversed.** The
  review account's earlier double-completion (rice 500 → 300 → 100 g, with two
  `used` events) is left exactly as recorded: the rice quantity was not restored
  and the consumption history was not backfilled or edited. New completions are
  idempotent, but completion idempotency keys on the slot date and does not
  reconcile pre-existing ad-hoc `record_consumption` events made outside the
  completion path.
- **Best-effort input freshness (unchanged).** `meal_plans.version` is the atomic
  concurrency control; the proposal-freshness comparison (regenerate-and-match
  plus the all-inputs basis hash) runs as reads just before the RPC and is NOT a
  transaction-level guarantee. The code does not claim concurrent input changes
  are impossible.
- **Completion-versus-replanning concurrency not yet exhaustively verified.**
  `complete_meal` and `accept_replan` are each individually atomic and
  serialized (advisory locks; the `FOR UPDATE` plan-row lock). A completion that
  lands concurrently with a replan acceptance is expected to be preserved by the
  completed-slot locking, but the interleaving of the two RPCs under true
  contention has not been load-tested; this remains an outstanding verification
  item before production.
- **Completion requires an active-plan slot.** Only a meal that is a slot in the
  current active plan can be marked cooked (the RPC validates slot + recipe); a
  meal from an archived version is not completable, though its date-keyed
  completion still blocks re-completion.
- **Servings/instructions for custom recipes are not persisted** (no column);
  they display only for catalog-matched titles. The 16-recipe catalog improves
  but does not exhaust fresh-ingredient rescue coverage. The engine's "monthly"
  remains a 28-day period with a 7-day planning horizon, labelled honestly.
