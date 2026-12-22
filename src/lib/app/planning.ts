import type { AppContext } from './context.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import {
  toCandidateRecipes,
  toConfirmedBatches,
  toOptimizerProfile,
  emptyPriceBook,
  type ProfileRow,
  type RecipeRow,
  type InventoryRow,
} from './mapping.ts'
import type { ProjectedMetrics } from './metrics.ts'
import { optimizeMealPlan } from '../engine/optimizer/index.ts'
import type {
  OptimizedPlan,
  OptimizerInput,
  OptimizerProfile,
  OptimizerSlot,
  PriceBook,
} from '../engine/optimizer/index.ts'
import type { AuthoritativeState } from '../engine/replanning/index.ts'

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
  // Stable hash of the inputs that affect the plan: profile, candidate recipe
  // ids, and inventory (id+quantity+expiry). A change in any of these between
  // generation and confirmation means the proposal is stale.
  inputsHash: string
  referenceDate: string
}

function stableInputsHash(
  profile: OptimizerProfile,
  recipeIds: Array<string | number>,
  inventory: InventoryRow[],
): string {
  const parts = [
    `b:${profile.budgetAmount}:${profile.budgetPeriod}:${profile.householdSize}`,
    `d:${[...profile.dietaryConstraints].sort().join(',')}`,
    `r:${[...recipeIds].map(String).sort().join(',')}`,
    `i:${[...inventory]
      .map((x) => `${x.id}/${x.quantity}/${x.unit}/${x.expires_on ?? '-'}`)
      .sort()
      .join(',')}`,
  ]
  return fnv1a(parts.join('|'))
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
}

// Reads profile, recipes, and inventory for the signed-in user, maps them into
// the optimizer input, and returns the proposal. Persists nothing.
export async function generatePlanProposal(
  ctx: AppContext,
  options: GenerateOptions,
): Promise<Result<PlanProposal>> {
  const profileRes = await ctx.db.from('profiles').select('budget_amount, budget_period, household_size, dietary_constraints').maybeSingle()
  if (profileRes.error) return err('backend', fromBackendError(profileRes.error).message, { cause: profileRes.error.code })
  if (!profileRes.data) return err('not_found', 'no profile; set budget and preferences first')
  const profile = toOptimizerProfile(profileRes.data as ProfileRow)

  const recipesRes = await ctx.db.from('recipes').select('id, title, ingredients, cost_per_serving, tags, deleted_at').is('deleted_at', null)
  if (recipesRes.error) return err('backend', fromBackendError(recipesRes.error).message, { cause: recipesRes.error.code })
  const candidateRecipes = toCandidateRecipes((recipesRes.data ?? []) as RecipeRow[])

  const invRes = await ctx.db.from('inventory_items').select('id, name, quantity, unit, cost, purchased_at, expires_on, storage, perishability_hint')
  if (invRes.error) return err('backend', fromBackendError(invRes.error).message, { cause: invRes.error.code })
  const inventoryRows = (invRes.data ?? []) as InventoryRow[]
  const { batches } = toConfirmedBatches(inventoryRows, options.referenceDate)

  const activeRes = await ctx.db.from('meal_plans').select('version').eq('status', 'active').maybeSingle()
  if (activeRes.error) return err('backend', fromBackendError(activeRes.error).message, { cause: activeRes.error.code })
  const activePlanVersion = activeRes.data ? (activeRes.data as { version: number }).version : null

  const input: OptimizerInput = {
    profile,
    slots: options.slots,
    candidateRecipes,
    inventory: batches,
    priceBook: options.priceBook ?? emptyPriceBook(),
    referenceDate: options.referenceDate,
    planHorizonDays: options.planHorizonDays,
    nodeCap: options.nodeCap,
  }

  const plan = optimizeMealPlan(input)

  const projected: ProjectedMetrics = {
    kind: 'projected',
    planVersion: activePlanVersion ?? 0,
    urgencyUtil: plan.projectedUrgencyUtil,
    savingsDollarsString: plan.projectedSavingsDollarsString,
    savingsComplete: plan.projectedSavingsComplete,
    wastePreventedEstimate: plan.wastePreventedEstimate,
    withinBudget: plan.withinBudget,
    budgetDollarsString: plan.budgetDollarsString,
    totalPurchaseDollarsString: plan.totalPurchaseDollarsString,
  }

  const basis: ProposalBasis = {
    activePlanVersion,
    inputsHash: stableInputsHash(profile, candidateRecipes.map((r) => r.recipeId), inventoryRows),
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
  entries: ConfirmEntry[]
  // The basis the proposal was generated against; re-checked before confirming.
  basis: ProposalBasis
}

export interface ConfirmResult {
  planId: number
  version: number
  entryCount: number
}

// Confirms a plan atomically through confirm_plan. Before calling the RPC it
// re-derives the current basis and refuses if relevant state changed since the
// proposal was generated (so a confirmation can't silently apply a plan built
// from stale inventory/profile). The RPC itself enforces stale-version and
// duplicate-confirmation rejection inside one transaction.
export async function confirmPlan(ctx: AppContext, input: ConfirmInput): Promise<Result<ConfirmResult>> {
  if (!Number.isInteger(input.planId) || input.planId <= 0) return err('validation', 'planId must be a positive integer')
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) return err('validation', 'expectedVersion must be >= 1')

  // Change detection: re-read the inputs and compare to the proposal basis.
  const current = await currentBasis(ctx, input.basis.referenceDate)
  if (!current.ok) return current
  if (current.data.activePlanVersion !== input.basis.activePlanVersion || current.data.inputsHash !== input.basis.inputsHash) {
    return err('conflict', 'state changed since the proposal was generated; regenerate before confirming', {
      cause: 'stale_basis',
    })
  }

  const entriesJson = input.entries.map((e) => ({
    plan_date: e.planDate,
    recipe_id: e.recipeId,
    urgency_score: e.urgencyScore,
    projected_savings: e.projectedSavings ?? 0,
    score_inputs: e.scoreInputs ?? {},
  }))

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

async function currentBasis(ctx: AppContext, referenceDate: string): Promise<Result<ProposalBasis>> {
  const profileRes = await ctx.db.from('profiles').select('budget_amount, budget_period, household_size, dietary_constraints').maybeSingle()
  if (profileRes.error) return err('backend', fromBackendError(profileRes.error).message, { cause: profileRes.error.code })
  if (!profileRes.data) return err('not_found', 'no profile')
  const profile = toOptimizerProfile(profileRes.data as ProfileRow)

  const recipesRes = await ctx.db.from('recipes').select('id, title, ingredients, cost_per_serving, tags, deleted_at').is('deleted_at', null)
  if (recipesRes.error) return err('backend', fromBackendError(recipesRes.error).message, { cause: recipesRes.error.code })
  const candidateRecipes = toCandidateRecipes((recipesRes.data ?? []) as RecipeRow[])

  const invRes = await ctx.db.from('inventory_items').select('id, name, quantity, unit, cost, purchased_at, expires_on, storage, perishability_hint')
  if (invRes.error) return err('backend', fromBackendError(invRes.error).message, { cause: invRes.error.code })
  const inventoryRows = (invRes.data ?? []) as InventoryRow[]

  const activeRes = await ctx.db.from('meal_plans').select('version').eq('status', 'active').maybeSingle()
  if (activeRes.error) return err('backend', fromBackendError(activeRes.error).message, { cause: activeRes.error.code })
  const activePlanVersion = activeRes.data ? (activeRes.data as { version: number }).version : null

  return ok({
    activePlanVersion,
    inputsHash: stableInputsHash(profile, candidateRecipes.map((r) => r.recipeId), inventoryRows),
    referenceDate,
  })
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

// Persists the authoritative state produced by a replan (ReplanResult.
// authoritativeState) against the plan it belongs to. Upserts the one-per-owner
// row so skipped slots, processed-event fingerprints, snapshot version, and
// ordering metadata survive across replans. The owner_id is never supplied.
export async function persistAuthoritativeState(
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
