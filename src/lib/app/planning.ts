import type { AppContext } from './context.ts'
import { assertServer } from './server-guard.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import {
  toCandidateRecipes,
  toConfirmedBatches,
  toOptimizerProfile,
  type ProfileRow,
  type RecipeRow,
  type InventoryRow,
} from './mapping.ts'
import { emptyPriceBook } from './pricebook.ts'
import type { ProjectedMetrics } from './metrics.ts'
import { optimizeMealPlan } from '../engine/optimizer/index.ts'
import type {
  OptimizedPlan,
  OptimizerInput,
  OptimizerProfile,
  OptimizerSlot,
  PriceBook,
} from '../engine/optimizer/index.ts'
import { replan, fingerprintEvent } from '../engine/replanning/index.ts'
import type {
  AuthoritativeState,
  CompletedOutcome,
  InventorySnapshot,
  PreviousPlan,
  ProcessedEventRecord,
  ReplanEvent,
  ReplanInput,
  ReplanInventoryBatch,
  ReplanResult,
} from '../engine/replanning/index.ts'
import { budgetWindow, isWithinWindow } from './period.ts'
import { isValidDate } from './validation.ts'

assertServer()

// Services 5, 6, 7.
// 5: READ-ONLY plan generation / replanning proposals. These NEVER write to
//    meal_plans, plan_entries, or replan_state. A dashboard read or a preview
//    request calls generatePlanProposal and gets an engine result with a basis
//    fingerprint; nothing is persisted until confirmPlan is called explicitly.
// 6: Atomic confirmation through the confirm_plan RPC, with stale-version
//    protection and change detection since the proposal was generated.
// 7: Durable authoritative-state retrieval and persistence (replan_state),
//    including processed-event fingerprints, snapshot versions, skipped slots,
//    and ordering metadata. The stored state is never trusted from the client:
//    it is read from and written to the owner's RLS-scoped row only.

// ---------- 5. Read-only proposal ----------

export interface PlanProposal {
  plan: OptimizedPlan
  projected: ProjectedMetrics
  // A fingerprint of the state the proposal was generated against. Confirmation
  // compares it to current state to detect relevant changes since generation.
  basis: ProposalBasis
}

export interface ProposalBasis {
  // The active plan version at generation time (null if none active).
  activePlanVersion: number | null
  // Stable hash of EVERY planning input: profile preferences, recipe CONTENTS
  // (not just ids), inventory, actual grocery spend, authoritative replan state,
  // the period boundaries, and the validated price-book inputs. A change in any
  // of these between generation and confirmation makes the proposal stale.
  inputsHash: string
  referenceDate: string
}

// All inputs that can affect a plan proposal, read once under the caller's RLS.
interface PlanningInputs {
  profile: OptimizerProfile
  recipeRows: RecipeRow[]
  inventoryRows: InventoryRow[]
  activePlanVersion: number | null
  // Grocery-spend ledger rows (actual spend) and the replan-state fingerprint,
  // so a change to either is reflected in the freshness hash.
  grocerySpendKey: string
  replanStateKey: string
}

async function gatherPlanningInputs(ctx: AppContext): Promise<Result<PlanningInputs>> {
  const profileRes = await ctx.db.from('profiles').select('budget_amount, budget_period, household_size, dietary_constraints').maybeSingle()
  if (profileRes.error) return err('backend', fromBackendError(profileRes.error).message, { cause: profileRes.error.code })
  if (!profileRes.data) return err('not_found', 'no profile; set budget and preferences first')
  const profile = toOptimizerProfile(profileRes.data as ProfileRow)

  const recipesRes = await ctx.db.from('recipes').select('id, title, ingredients, cost_per_serving, tags, deleted_at').is('deleted_at', null)
  if (recipesRes.error) return err('backend', fromBackendError(recipesRes.error).message, { cause: recipesRes.error.code })
  const recipeRows = (recipesRes.data ?? []) as RecipeRow[]

  const invRes = await ctx.db.from('inventory_items').select('id, name, quantity, unit, cost, purchased_at, expires_on, storage, perishability_hint')
  if (invRes.error) return err('backend', fromBackendError(invRes.error).message, { cause: invRes.error.code })
  const inventoryRows = (invRes.data ?? []) as InventoryRow[]

  const activeRes = await ctx.db.from('meal_plans').select('version').eq('status', 'active').maybeSingle()
  if (activeRes.error) return err('backend', fromBackendError(activeRes.error).message, { cause: activeRes.error.code })
  const activePlanVersion = activeRes.data ? (activeRes.data as { version: number }).version : null

  // Actual grocery spend: fold each row's identity so any add/change shifts it.
  const spendRes = await ctx.db.from('grocery_spend').select('id, amount, period_anchor, budget_period, external_ref')
  if (spendRes.error) return err('backend', fromBackendError(spendRes.error).message, { cause: spendRes.error.code })
  const grocerySpendKey = [...((spendRes.data ?? []) as Array<{ id: number; amount: number; period_anchor: string; budget_period: string; external_ref: string | null }>)]
    .map((s) => `${s.id}/${s.amount}/${s.period_anchor}/${s.budget_period}/${s.external_ref ?? '-'}`)
    .sort()
    .join(',')

  // Authoritative replan state: snapshot version + processed-event ids/fingerprints.
  const stateRes = await ctx.db.from('replan_state').select('snapshot_version, processed_events, last_budget_event_id, last_dietary_event_id').maybeSingle()
  if (stateRes.error) return err('backend', fromBackendError(stateRes.error).message, { cause: stateRes.error.code })
  const stateRow = stateRes.data as { snapshot_version: number; processed_events: ProcessedEventRecord[]; last_budget_event_id: string | null; last_dietary_event_id: string | null } | null
  const replanStateKey = stateRow
    ? `${stateRow.snapshot_version}|${(stateRow.processed_events ?? []).map((p) => `${p.eventId}:${p.fingerprint}`).sort().join(',')}|${stateRow.last_budget_event_id ?? '-'}|${stateRow.last_dietary_event_id ?? '-'}`
    : 'none'

  return ok({ profile, recipeRows, inventoryRows, activePlanVersion, grocerySpendKey, replanStateKey })
}

// Full freshness hash over every planning input. Recipe CONTENTS are hashed
// (title + ingredients + tags + cost + deleted_at), not just ids, so editing a
// recipe invalidates a proposal. Period boundaries and the validated price-book
// inputs are hashed from the proposal options (periodKey, priceKey).
function stableInputsHash(
  inputs: PlanningInputs,
  periodKey: string,
  priceKey: string,
): string {
  const { profile, recipeRows, inventoryRows } = inputs
  const parts = [
    `b:${profile.budgetAmount}:${profile.budgetPeriod}:${profile.householdSize}`,
    `d:${[...profile.dietaryConstraints].sort().join(',')}`,
    `r:${[...recipeRows]
      .map((x) => `${x.id}|${x.title}|${x.cost_per_serving}|${JSON.stringify(x.ingredients)}|${JSON.stringify([...(x.tags ?? [])].sort())}|${x.deleted_at ?? '-'}`)
      .sort()
      .join(';')}`,
    `i:${[...inventoryRows]
      .map((x) => `${x.id}/${x.quantity}/${x.unit}/${x.expires_on ?? '-'}/${x.purchased_at ?? '-'}/${x.storage}/${x.perishability_hint}`)
      .sort()
      .join(',')}`,
    `s:${inputs.grocerySpendKey}`,
    `rs:${inputs.replanStateKey}`,
    `p:${periodKey}`,
    `pb:${priceKey}`,
  ]
  return fnv1a(parts.join('|'))
}

// Canonical key for a validated price book, so a change to the price inputs
// invalidates a proposal. Order-independent.
function priceBookKey(book: PriceBook): string {
  return [...book.entries]
    .map((e) => `${e.ingredientKey}/${e.unit}/${e.pricePerUnitDollars}`)
    .sort()
    .join(',')
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export interface GenerateOptions {
  slots: OptimizerSlot[]
  referenceDate: string
  planHorizonDays?: number
  nodeCap?: number
  priceBook?: PriceBook
  // Period boundary this proposal is scoped to; hashed into the basis so a
  // change to the period invalidates the proposal. Defaults to the referenceDate
  // when omitted (single-window callers).
  periodAnchor?: string
}

// Builds the OptimizerInput from gathered inputs for a given proposal request.
function toOptimizerInput(
  inputs: PlanningInputs,
  options: GenerateOptions,
  priceBook: PriceBook,
): OptimizerInput {
  const { batches } = toConfirmedBatches(inputs.inventoryRows, options.referenceDate)
  return {
    profile: inputs.profile,
    slots: options.slots,
    candidateRecipes: toCandidateRecipes(inputs.recipeRows),
    inventory: batches,
    priceBook,
    referenceDate: options.referenceDate,
    planHorizonDays: options.planHorizonDays,
    nodeCap: options.nodeCap,
  }
}

// Reads every planning input for the signed-in user, maps them into the
// optimizer input, and returns the proposal. Persists nothing.
export async function generatePlanProposal(
  ctx: AppContext,
  options: GenerateOptions,
): Promise<Result<PlanProposal>> {
  const gathered = await gatherPlanningInputs(ctx)
  if (!gathered.ok) return gathered
  const inputs = gathered.data

  const priceBook = options.priceBook ?? emptyPriceBook()
  const plan = optimizeMealPlan(toOptimizerInput(inputs, options, priceBook))

  const projected: ProjectedMetrics = {
    kind: 'projected',
    planVersion: inputs.activePlanVersion ?? 0,
    urgencyUtil: plan.projectedUrgencyUtil,
    savingsDollarsString: plan.projectedSavingsDollarsString,
    savingsComplete: plan.projectedSavingsComplete,
    wastePreventedEstimate: plan.wastePreventedEstimate,
    withinBudget: plan.withinBudget,
    budgetDollarsString: plan.budgetDollarsString,
    totalPurchaseDollarsString: plan.totalPurchaseDollarsString,
  }

  const periodKey = options.periodAnchor ?? options.referenceDate
  const basis: ProposalBasis = {
    activePlanVersion: inputs.activePlanVersion,
    inputsHash: stableInputsHash(inputs, periodKey, priceBookKey(priceBook)),
    referenceDate: options.referenceDate,
  }

  return ok({ plan, projected, basis })
}

// ---------- 6. Atomic confirmation ----------

export interface ConfirmEntry {
  planDate: string
  recipeId: number
  urgencyScore: number
  projectedSavings?: number
  scoreInputs?: Record<string, unknown>
}

export interface ConfirmInput {
  planId: number
  expectedVersion: number
  // The EXACT proposal-generation options the entries came from. Confirmation
  // deterministically regenerates the plan from these server-side and requires
  // the submitted entries to match the engine's proposed assignment, so a client
  // cannot confirm a hand-adjusted or constraint-violating plan.
  generateOptions: GenerateOptions
  entries: ConfirmEntry[]
  // The basis the proposal was generated against; re-checked before confirming.
  basis: ProposalBasis
}

export interface ConfirmResult {
  planId: number
  version: number
  entryCount: number
}

// Confirms a plan atomically through confirm_plan.
//
// Tamper protection (requirement 2): rather than trusting the submitted entries,
// confirmation deterministically REGENERATES the plan server-side from the same
// generateOptions, under the caller's authenticated context and current DB
// inputs, and requires every submitted entry to match the engine's proposed
// assignment (same recipe per date) and the proposed set to be fully covered.
// The engine itself enforces dietary, budget, inventory, expiry, and scheduling
// constraints during that regeneration, so a valid-looking but altered or
// constraint-violating entry set is rejected. No signing infrastructure.
//
// Freshness (requirement 3): the regenerated basis is compared to the submitted
// basis over ALL planning inputs. The RPC enforces stale-version and
// duplicate-confirmation rejection atomically. Transaction-level input freshness
// is NOT guaranteed (see docs); meal_plans.version is the authoritative atomic
// concurrency control.
export async function confirmPlan(ctx: AppContext, input: ConfirmInput): Promise<Result<ConfirmResult>> {
  if (!Number.isInteger(input.planId) || input.planId <= 0) return err('validation', 'planId must be a positive integer')
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) return err('validation', 'expectedVersion must be >= 1')
  if (!input.basis || typeof input.basis.inputsHash !== 'string' || !isValidDate(input.basis.referenceDate)) {
    return err('validation', 'a well-formed proposal basis is required')
  }
  if (!input.generateOptions || !isValidDate(input.generateOptions.referenceDate)) {
    return err('validation', 'the original generate options are required to regenerate the proposal')
  }
  if (!Array.isArray(input.entries) || input.entries.length === 0) {
    return err('validation', 'at least one plan entry is required')
  }

  // Deterministically regenerate the proposal server-side (last reads before the
  // RPC). This both recomputes the freshness basis and yields the engine's
  // authoritative assignment to validate entries against.
  const regen = await generatePlanProposal(ctx, input.generateOptions)
  if (!regen.ok) return regen

  // Freshness: the regenerated basis must match the submitted one across all
  // planning inputs (and the active plan version).
  if (
    regen.data.basis.activePlanVersion !== input.basis.activePlanVersion ||
    regen.data.basis.inputsHash !== input.basis.inputsHash
  ) {
    return err('conflict', 'state changed since the proposal was generated; regenerate before confirming', {
      cause: 'stale_basis',
    })
  }

  // Entries must EQUAL the engine's proposed assignment: one entry per filled
  // slot, same (date, recipeId). This rejects altered, added, dropped, or
  // reordered-recipe entries, and anything the engine declined to fill.
  const proposed = regen.data.plan.slotDecisions.filter((d) => d.chosenRecipeId !== null)
  const proposedByDate = new Map<string, string | number>()
  for (const d of proposed) proposedByDate.set(String(d.date), d.chosenRecipeId as string | number)

  if (input.entries.length !== proposed.length) {
    return err('conflict', 'submitted entries do not match the engine proposal (count mismatch)', { cause: 'altered_entries' })
  }
  const seenDates = new Set<string>()
  for (let i = 0; i < input.entries.length; i++) {
    const e = input.entries[i]
    if (!isValidDate(e.planDate)) {
      return err('validation', 'plan entries failed validation', { fields: { [`entries[${i}].planDate`]: 'invalid date' } })
    }
    const key = String(e.planDate)
    if (seenDates.has(key)) {
      return err('conflict', `duplicate entry date ${key}`, { cause: 'altered_entries' })
    }
    seenDates.add(key)
    const expected = proposedByDate.get(key)
    if (expected === undefined) {
      return err('conflict', `entry date ${key} is not in the engine proposal`, { cause: 'altered_entries' })
    }
    if (String(e.recipeId) !== String(expected)) {
      return err('conflict', `entry for ${key} does not match the engine's chosen recipe`, { cause: 'altered_entries' })
    }
  }

  // Build the confirmed entries from the ENGINE's decision, not from the
  // client's numbers, so urgency/savings cannot be forged either.
  const decisionByDate = new Map<string, (typeof proposed)[number]>()
  for (const d of proposed) decisionByDate.set(String(d.date), d)
  const entriesJson = input.entries.map((e) => {
    const d = decisionByDate.get(String(e.planDate))!
    return {
      plan_date: e.planDate,
      recipe_id: d.chosenRecipeId,
      urgency_score: Number(d.urgencyUtil.toFixed(3)),
      projected_savings: 0,
      score_inputs: {},
    }
  })

  const { data, error } = await ctx.db.rpc('confirm_plan', {
    p_plan_id: input.planId,
    p_expected_version: input.expectedVersion,
    p_entries: entriesJson,
  })
  if (error) {
    const msg = (error.message ?? '').toLowerCase()
    if (msg.includes('stale plan version')) return err('conflict', error.message ?? 'stale plan version', { cause: 'stale_version' })
    if (msg.includes('already active')) return err('conflict', error.message ?? 'duplicate confirmation', { cause: 'duplicate' })
    return { ok: false, error: fromBackendError(error, 'plan confirmation was rejected') }
  }
  const rows = Array.isArray(data) ? data : data ? [data] : []
  const r = rows[0] as { out_plan_id: number; out_version: number; out_entry_count: number } | undefined
  if (!r) return err('backend', 'confirm_plan returned no result')
  return ok({ planId: r.out_plan_id, version: r.out_version, entryCount: r.out_entry_count })
}

// ---------- 7. Durable authoritative-state persistence ----------

interface ReplanStateRow {
  plan_id: number
  snapshot_version: number
  current_inventory: AuthoritativeState['currentInventory']
  profile_state: OptimizerProfile
  skipped_slot_ids: Array<string | number>
  processed_events: AuthoritativeState['nextProcessedEvents']
  last_budget_change_at: string | null
  last_dietary_change_at: string | null
  last_budget_event_id: string | null
  last_dietary_event_id: string | null
}

// Reads the owner's authoritative state (one row per user), or null if none.
// The returned shape is exactly what ReplanInput.priorState + InventorySnapshot
// need to resume a replan. Never sourced from the client.
export async function getAuthoritativeState(
  ctx: AppContext,
): Promise<Result<(AuthoritativeState & { planId: number }) | null>> {
  const { data, error } = await ctx.db
    .from('replan_state')
    .select('plan_id, snapshot_version, current_inventory, profile_state, skipped_slot_ids, processed_events, last_budget_change_at, last_dietary_change_at, last_budget_event_id, last_dietary_event_id')
    .maybeSingle()
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })
  if (!data) return ok(null)
  const row = data as ReplanStateRow
  return ok({
    planId: row.plan_id,
    snapshotVersion: row.snapshot_version,
    currentInventory: row.current_inventory ?? [],
    profile: row.profile_state,
    skippedSlotIds: row.skipped_slot_ids ?? [],
    nextProcessedEvents: row.processed_events ?? [],
    lastBudgetChangeAt: row.last_budget_change_at,
    lastDietaryChangeAt: row.last_dietary_change_at,
    lastBudgetEventId: row.last_budget_event_id,
    lastDietaryEventId: row.last_dietary_event_id,
  })
}

// Internal writer: persists an authoritative state (computed server-side by
// acceptReplan) against the plan it belongs to. Upserts the one-per-owner row so
// skipped slots, processed-event fingerprints, snapshot version, and ordering
// metadata survive across replans. The owner_id is never supplied. NOT exported
// from the service barrel: the sanctioned entry point is acceptReplan, which
// recomputes the state rather than accepting it from the client.
async function persistAuthoritativeState(
  ctx: AppContext,
  planId: number,
  state: AuthoritativeState,
): Promise<Result<void>> {
  if (!Number.isInteger(planId) || planId <= 0) return err('validation', 'planId must be a positive integer')
  const row = {
    plan_id: planId,
    snapshot_version: state.snapshotVersion,
    current_inventory: state.currentInventory,
    profile_state: state.profile,
    skipped_slot_ids: state.skippedSlotIds,
    processed_events: state.nextProcessedEvents,
    last_budget_change_at: state.lastBudgetChangeAt,
    last_dietary_change_at: state.lastDietaryChangeAt,
    last_budget_event_id: state.lastBudgetEventId,
    last_dietary_event_id: state.lastDietaryEventId,
    updated_at: new Date().toISOString(),
  }

  const existing = await ctx.db.from('replan_state').select('id').maybeSingle()
  if (existing.error) return err('backend', fromBackendError(existing.error).message, { cause: existing.error.code })

  const write = existing.data
    ? await ctx.db.from('replan_state').update(row).eq('id', (existing.data as { id: number }).id).select('id').single()
    : await ctx.db.from('replan_state').insert(row).select('id').single()
  if (write.error) return err('backend', fromBackendError(write.error).message, { cause: write.error.code })
  return ok(undefined)
}

// ---------- Adaptive replan service (Phase 4.4.4, requirement 1) ----------
//
// Runs the real replan() engine against:
//   - the active plan (previousPlan),
//   - the persisted authoritative state (priorState + snapshot processedEvents),
//   - CURRENT database inventory (already net of every record_consumption call),
//   - the owner's profile, recipes, and a validated price book,
// within a FIXED budget-period window derived from a persisted anchor.
//
// Double-deduction prevention: the single source of truth for inventory
// quantity is the database, which record_consumption already decremented
// atomically. The snapshot is therefore built from CURRENT (net) quantities,
// and every consumption_events row is marked as an ALREADY-PROCESSED event in
// the snapshot (its DB id as eventId, with the engine's canonical consumption
// fingerprint). Because those ids are in processedEvents and the snapshot
// quantity already reflects them, the engine never re-applies them — a replayed
// consumption event is recognised and skipped, never deducted a second time.
//
// This function is READ-ONLY: it computes a proposal and returns the new
// authoritativeState for the caller to inspect. Nothing is persisted until
// acceptReplan is called.

export interface ReplanOptions {
  referenceDate: string
  // Fixed budget-period anchor (persisted). Slots and completed outcomes outside
  // [anchor, anchor + period) are excluded so the budget window is enforced.
  periodAnchor: string
  // Non-consumption events to fold (skipped meals, budget/dietary changes, etc).
  // Consumption is NEVER passed here: it is already reflected in DB quantity and
  // recorded as a processed event, so passing it would risk a double deduction.
  events?: ReplanEvent[]
  // Actual spend already incurred this period, outside the completed-slot
  // outcomes (null = unknown, which keeps the remaining budget unknown).
  otherActualSpendDollarsString?: string | null
  // Per-slot completed outcomes (actual spend per finished meal), in-period only.
  completedOutcomes?: CompletedOutcome[]
  priceBook?: PriceBook
  rescheduleSkipped?: boolean
  nodeCap?: number
}

export interface ReplanProposal {
  result: ReplanResult
  planId: number
  // The authoritative state the server computed for this replan. On acceptance
  // it is RECOMPUTED server-side (acceptReplan does not take it back from the
  // client), so this is informational for a preview, not a token to replay.
  nextState: AuthoritativeState
}

interface ConsumptionEventRow {
  id: number
  inventory_item_id: number
  quantity: number
  unit: string
  occurred_at: string
}

// Builds the processed-event records for consumption already reflected in the
// DB snapshot. The eventId is the consumption_events row id (stable, unique);
// the fingerprint is the engine's canonical consumption fingerprint for the
// same payload, so a later replay of that event (same id) is detected.
function processedFromConsumption(rows: ConsumptionEventRow[]): ProcessedEventRecord[] {
  return rows.map((r) => {
    const e: ReplanEvent = {
      kind: 'consumption',
      eventId: `ce-${r.id}`,
      occurredAt: r.occurred_at,
      itemId: r.inventory_item_id,
      quantity: Number(r.quantity),
      unit: r.unit,
    }
    return { eventId: `ce-${r.id}`, fingerprint: fingerprintEvent(e) }
  })
}

// Computes a replan proposal entirely from authenticated context and current
// database inputs. Shared by replanActivePlan (preview, read-only) and
// acceptReplan (recompute-then-persist), so acceptance never trusts any
// client-supplied authoritative state.
async function computeReplan(
  ctx: AppContext,
  options: ReplanOptions,
): Promise<Result<ReplanProposal>> {
  // Prior authoritative state (may be absent on a first replan).
  const priorRes = await getAuthoritativeState(ctx)
  if (!priorRes.ok) return priorRes
  const prior = priorRes.data

  // Active plan + entries form the previousPlan.
  const activeRes = await ctx.db.from('meal_plans').select('id, version, budget_cap').eq('status', 'active').maybeSingle()
  if (activeRes.error) return err('backend', fromBackendError(activeRes.error).message, { cause: activeRes.error.code })
  if (!activeRes.data) return err('not_found', 'no active plan to replan')
  const active = activeRes.data as { id: number; version: number; budget_cap: number }

  const entriesRes = await ctx.db.from('plan_entries').select('id, plan_date, recipe_id').eq('plan_id', active.id)
  if (entriesRes.error) return err('backend', fromBackendError(entriesRes.error).message, { cause: entriesRes.error.code })
  const entryRows = (entriesRes.data ?? []) as Array<{ id: number; plan_date: string; recipe_id: number }>

  const window = budgetWindow(options.periodAnchor, await resolveBudgetPeriod(ctx))
  if (!window) return err('backend', 'could not resolve budget window')

  // previousPlan slots: keyed by plan_date, restricted to the fixed window.
  const inWindowEntries = entryRows.filter((e) => isWithinWindow(e.plan_date, window))
  const previousPlan: PreviousPlan = {
    planVersion: active.version,
    slots: inWindowEntries.map((e) => ({ slotId: e.plan_date, date: e.plan_date })),
    assignments: inWindowEntries.map((e) => ({ slotId: e.plan_date, recipeId: e.recipe_id })),
  }

  // Profile + recipes.
  const profileRes = await ctx.db.from('profiles').select('budget_amount, budget_period, household_size, dietary_constraints').maybeSingle()
  if (profileRes.error) return err('backend', fromBackendError(profileRes.error).message, { cause: profileRes.error.code })
  if (!profileRes.data) return err('not_found', 'no profile')
  const profile = toOptimizerProfile(profileRes.data as ProfileRow)

  const recipesRes = await ctx.db.from('recipes').select('id, title, ingredients, cost_per_serving, tags, deleted_at').is('deleted_at', null)
  if (recipesRes.error) return err('backend', fromBackendError(recipesRes.error).message, { cause: recipesRes.error.code })
  const candidateRecipes = toCandidateRecipes((recipesRes.data ?? []) as RecipeRow[])

  // CURRENT inventory (already net of consumption). Build engine batches.
  const invRes = await ctx.db.from('inventory_items').select('id, name, quantity, unit, cost, purchased_at, expires_on, storage, perishability_hint')
  if (invRes.error) return err('backend', fromBackendError(invRes.error).message, { cause: invRes.error.code })
  const inventoryRows = (invRes.data ?? []) as InventoryRow[]
  const { batches } = toConfirmedBatches(inventoryRows, options.referenceDate)

  // Carry extra fields the replanner can use to recompute urgency.
  const snapshotBatches: ReplanInventoryBatch[] = batches.map((b) => {
    const row = inventoryRows.find((r) => r.id === b.itemId)!
    return {
      ...b,
      storage: row.storage,
      perishabilityHint: row.perishability_hint,
      purchasedAt: row.purchased_at,
    }
  })

  // Processed events: every recorded consumption is already reflected in the
  // net quantities above, so mark them processed (never deduct again). Merge
  // with any processed events carried in prior state.
  const consRes = await ctx.db.from('consumption_events').select('id, inventory_item_id, quantity, unit, occurred_at').eq('event_type', 'used')
  if (consRes.error) return err('backend', fromBackendError(consRes.error).message, { cause: consRes.error.code })
  const consumptionProcessed = processedFromConsumption((consRes.data ?? []) as ConsumptionEventRow[])
  const mergedProcessed = mergeProcessed(prior?.nextProcessedEvents ?? [], consumptionProcessed)

  const snapshot: InventorySnapshot = {
    snapshotVersion: (prior?.snapshotVersion ?? 0) + 1,
    processedEvents: mergedProcessed,
    batches: snapshotBatches,
  }

  // Completed outcomes and other spend, restricted to the fixed window.
  const completedOutcomes = (options.completedOutcomes ?? []).filter((o) => {
    const e = inWindowEntries.find((x) => String(x.plan_date) === String(o.slotId))
    return e !== undefined
  })

  const replanInput: ReplanInput = {
    previousPlan,
    completedOutcomes,
    otherActualSpendDollarsString: options.otherActualSpendDollarsString ?? null,
    snapshot,
    profile,
    candidateRecipes,
    priceBook: options.priceBook ?? emptyPriceBook(),
    events: options.events ?? [],
    referenceDate: options.referenceDate,
    rescheduleSkipped: options.rescheduleSkipped,
    nodeCap: options.nodeCap,
    priorState: prior
      ? {
          skippedSlotIds: prior.skippedSlotIds,
          lastBudgetChangeAt: prior.lastBudgetChangeAt,
          lastDietaryChangeAt: prior.lastDietaryChangeAt,
          lastBudgetEventId: prior.lastBudgetEventId,
          lastDietaryEventId: prior.lastDietaryEventId,
        }
      : undefined,
  }

  const result = replan(replanInput)
  return ok({ result, planId: active.id, nextState: result.authoritativeState })
}

// Preview (read-only): compute and return a replan proposal. Persists nothing.
export async function replanActivePlan(
  ctx: AppContext,
  options: ReplanOptions,
): Promise<Result<ReplanProposal>> {
  return computeReplan(ctx, options)
}

// Accept a replan (requirement 1): RECOMPUTE the proposal server-side from the
// authenticated context and current DB inputs, then persist the freshly
// computed authoritative state. The caller passes only the (server-validated)
// replan options — never an authoritative-state payload — so a forged state
// cannot be persisted. Returns the recomputed proposal alongside the persisted
// planId so the caller sees exactly what was stored.
//
// Atomicity: a replan changes no meal_plans/plan_entries rows; its only write is
// the single owner-scoped replan_state upsert, so acceptance is one write with
// no multi-step partial-write risk. If a future replan needs to also mutate the
// plan, that must move into one RPC transaction rather than ordered writes —
// this function reports a blocker instead in that case.
export async function acceptReplan(
  ctx: AppContext,
  options: ReplanOptions,
): Promise<Result<ReplanProposal>> {
  const recomputed = await computeReplan(ctx, options)
  if (!recomputed.ok) return recomputed
  const persisted = await persistAuthoritativeState(ctx, recomputed.data.planId, recomputed.data.nextState)
  if (!persisted.ok) return persisted
  return recomputed
}

async function resolveBudgetPeriod(ctx: AppContext): Promise<'weekly' | 'monthly'> {
  const res = await ctx.db.from('profiles').select('budget_period').maybeSingle()
  const period = res.data ? (res.data as { budget_period: 'weekly' | 'monthly' }).budget_period : 'weekly'
  return period
}

// Union two processed-event lists by eventId, keeping the first fingerprint seen
// (prior state's recorded fingerprint wins on conflict, which the engine then
// surfaces as a conflicting replay rather than silently overwriting).
function mergeProcessed(
  a: ProcessedEventRecord[],
  b: ProcessedEventRecord[],
): ProcessedEventRecord[] {
  const byId = new Map<string, string>()
  for (const p of a) if (!byId.has(p.eventId)) byId.set(p.eventId, p.fingerprint)
  for (const p of b) if (!byId.has(p.eventId)) byId.set(p.eventId, p.fingerprint)
  return [...byId].map(([eventId, fingerprint]) => ({ eventId, fingerprint }))
}
