# Engine Architecture and Testing

The Adaptive Food Rescue Engine is a set of pure, deterministic, dependency-free TypeScript modules under `src/lib/engine/`. It performs no database, network, or AI work: it consumes plain inputs and returns plain, JSON-serializable results. Persistence and the UI are separate layers built on top of it. All tests run on Node's built-in test runner (`node:test`); no test framework is installed.

Verified totals at Phase 3.5.4: **162 passing engine tests across five suites** — urgency 21, allocation 25, optimizer 40, replanning 39, integration 37.

## Modules

- **Urgency scoring** (`urgency/`) — normalized 0–100 expiration urgency from time-to-expiry, perishability, and storage; excludes expired items; emits explainable components.
- **Ingredient allocation** (`allocation/`) — conservative ingredient-name matching, exact rational unit conversion within compatible families (mass, volume, count), urgency-ordered multi-batch allocation, and simulated balances with strict conservation (`allocatedTotal + remainingQuantity === originalQuantity`, and no batch over-allocated).
- **Budget-constrained optimization** (`optimizer/`) — selects a recipe per slot over a shared inventory pool using exact integer-cent arithmetic.
- **Adaptive replanning** (`replanning/`) — recomputes only the remaining horizon in response to events, preserves completed meals and recorded consumption, folds events deterministically, and diffs previous vs proposed plans with evidence-based explanations.

## Optimization objective

The optimizer maximizes a single lexicographic objective, in this exact order:

1. **Hard feasibility** — within budget and no unpriced required purchase. A feasible plan can always leave a slot unfilled, so the primary plan is always feasible.
2. **Meal coverage** — number of feasibly filled slots.
3. **Urgency-weighted utilization** — a dimensionless sum over consumed batches of (fraction of the batch consumed × its urgency score). It ranks rescue effort; it does not order consumption by calendar date.
4. **Minimum additional spend** — exact integer cents.
5. **Existing-meal retention** — when a `stabilityHint` (the previous assignment) is supplied, prefer assignments that keep hinted recipes. This ranks strictly after minimum spend and before the deterministic ID tie-break; it never overrides feasibility, coverage, urgency, or spend.
6. **Deterministic ID tie-break** — the lexicographically smallest chosen-recipe id sequence.

Unpriced required purchases and over-budget fills never enter the primary plan; they are surfaced separately as confirmation alternatives. An unknown price blocks a fill only when that fill requires *buying* the ingredient: fully covered unpriced inventory is allocated and remains usable at no cost, while an unknown-priced *required purchase* is confirmation-required rather than treated as free.

## Integration test scenarios

The integration suite (`src/lib/engine/integration/`) drives the real public exports end to end over a shared, deterministic seven-day college-student fixture ($45 weekly budget, vegetarian constraint, mixed-unit/mixed-expiry inventory, milk deliberately unpriced).

- **S1 — full pipeline.** Feasible within-budget plan; inventory conservation across all batches; the dietary-conflicting decoy recipe is never selected; the seven-day fixture covers all seven slots and draws down at least three inventory batches with nonzero total utilization (guarding against an empty-but-feasible plan passing). A controlled single-slot fixture proves fully-covered unpriced milk inventory is allocated with no purchase (`hasUnpricedPurchase: false`, purchase `$0.00`, zero shortfalls) while projected savings are still incomplete (`projectedSavingsComplete: false`, `projectedSavingsDollarsString: null`) because the consumed milk has no price — two distinct properties asserted unconditionally. A separate assertion verifies the actual objective property: a plan consuming a higher-urgency batch yields a higher `projectedUrgencyUtil` than one consuming a low-urgency batch (not a chronological claim).
- **S2 — determinism and units.** Byte-identical repeated runs; exact compatible-unit conversion (0.1 kg draws 100 g); incompatible-family requests produce an `incompatibleUnits` shortfall, never a guess.
- **S3 — adaptive replan.** After advancing the reference date with completed meals, a new-grocery event, and a consumption event: past slots lock unchanged, only remaining slots re-optimize, consumption deducts exactly once, inventory expired at the new reference date is excluded via urgency recompute, remaining budget equals budget minus known locked spend, and inputs are never mutated.
- **S4 — cross-replan continuity.** Replayed events are not re-applied; an older, previously-unseen budget event cannot overwrite a newer setting; reordered event batches are deep-equal.
- **S5 — skipped meals and separation.** An explicitly skipped slot is not refilled unless `rescheduleSkipped` is set; projections stay distinct from measured outcomes.
- **S6 — budget-period boundary (see caller contract below).**
- **S7 — overspend honesty.** With known spend exceeding the budget and unknown additional spend, overspend is reported as a confirmed minimum (`overspentIsMinimum`) while the exact total and remaining budget stay unknown; overall budget compliance is not claimed.
- **S8 — search quality under tight caps (see below).**
- **S9 — independent oracle.** A test-local brute-force enumerator, independent of optimizer internals, reproduces the lexicographic objective and is checked against the optimizer on cases that genuinely distinguish urgency, spend, retention, and deterministic id tie-breaking (not merely equivalent recipes).
- **S10 — evidence-based explanations.** A dietary replacement is attributed only via a verified pinned evaluation; under a capped search the explanation is marked `incompleteDueToSearchCap` and makes no unsupported affordability or superior-score claim.

## Search-quality improvement (Phase 3.5.3)

The optimizer runs a bounded depth-first search over slot assignments, limited by a node cap that counts candidate evaluations and is shared across optimization and replanning's explanation evaluations.

A defect was found and fixed: the search previously scored only *complete* leaves (all slots assigned), so a cap that truncated before any leaf was reached discarded all feasible partial progress and returned an empty plan — even though feasible per-slot choices had already been evaluated. The fix maintains a feasible incumbent throughout: each feasible choice updates the incumbent (both the retention-aware and no-retention incumbents) the moment it is evaluated, treating not-yet-decided slots as unfilled. This adds no extra evaluations, never exceeds the cap, and preserves the exact lexicographic objective and tie-break.

Before vs after, on the reproduced two-slot/two-feasible-recipe case:

| nodeCap | before (filled) | after (filled) | optimalWithinBounds |
|---|---|---|---|
| 1 | 0 (empty) | 1 | false |
| 2 | 0 (empty) | 1 | false |
| 3 | 0 (empty) | 1 | false |
| uncapped | 2 | 2 | true |

Optimality is never claimed when the search is truncated (`optimalWithinBounds: false`), and fully enumerated runs still match the independent oracle.

## Authoritative-state caller contract

`replan` is stateless: it returns an `authoritativeState` (advanced `snapshotVersion`, `nextProcessedEvents` with payload fingerprints, merged skipped-slot set, and last budget/dietary change timestamps and event ids) that the **caller must persist and pass back** on the next call (via the snapshot's `processedEvents` and `priorState`). The engine does not persist anything itself. Correct single-channel inventory accounting, cross-replan idempotency, and stale-event rejection all depend on the caller advancing this state faithfully. This contract must be honored by the persistence layer before database integration.

## Budget-period boundary — documented limitation

The budget-period horizon is measured from the **current reference date**, not from a fixed original period start. Verified behavior (test: "a slot past the ORIGINAL period end is accepted when within 7 days of the ADVANCED reference date"): with a weekly period and reference date `2027-01-10` (period end `2027-01-16`), advancing the reference date to `2027-01-13` causes a slot on `2027-01-19` — past the original end but within seven days of the new reference date — to be **accepted**, with no period-exceeded warning.

The engine therefore does **not** enforce a fixed original period boundary across a reference-date advance. Enforcing fixed period boundaries (so a weekly budget funds a bounded calendar window regardless of how often replanning occurs) is the **caller's responsibility** and must be handled before database integration. This is documented behavior, not internal enforcement.

## Measured vs projected outcomes

The engine strictly separates the two. Projected figures (`projectedUrgencyUtil`, `projectedSavingsDollarsString`, `wastePreventedEstimate`) are estimates computed from the proposed plan and are labeled as such; when any consumed batch is unpriced, projected savings are reported as incomplete (`projectedSavingsComplete: false`, value `null`) rather than understated. Measured outcomes come only from recorded consumption events and actual spend carried in `completedOutcomes`; the optimizer's planned purchase figures are never used as actuals.

## Remaining limitations

- Bounded search: at a tight node cap the result is the best feasible assignment discovered, reported with `optimalWithinBounds: false` — not a guaranteed optimum. The search preserves every evaluated feasible choice as a candidate incumbent, but it may still return an empty plan if no feasible choice is discovered within the cap.
- The independent oracle covers single-/dual-mass-ingredient instances; broader unit-family oracle coverage is future work.
- Dietary matching is exact-tag only and never asserts allergy safety.
- Prices are caller-supplied; an unknown price for a required purchase is confirmation-required, never zero, while fully covered unpriced inventory remains usable at no cost.
- Fixed budget-period boundary enforcement is the caller's responsibility (above).
