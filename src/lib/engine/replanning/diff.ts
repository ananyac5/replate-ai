import type { OptimizedPlan, OptimizerInput } from '../optimizer/index.ts'
import { optimizeMealPlan } from '../optimizer/index.ts'
import type { PreviousAssignment, SlotDiff } from './types.ts'

function idKey(id: string | number | null): string {
  return id === null ? '\u0000null' : String(id)
}

export interface PinnedEvidence {
  context: 'pinnedEvaluation'
  dietaryBlocked: boolean
  unavailable: boolean
  unaffordable: boolean
  unaffordableDeterminable: boolean // false when a capped search or unknown price prevents a sound affordability conclusion
}

export interface DiffContext {
  referenceDate: string
  proposed: OptimizedPlan
  previousBySlot: Map<string, PreviousAssignment>
  // Pins a single slot to a recipe (preserving the slot's servings) and returns
  // interpreted evidence, sharing the remaining evaluation allowance. Returns
  // null when the allowance is exhausted (evidence unavailable within budget).
  pinnedEvaluate: (slotId: string | number, recipeId: string | number) => PinnedEvidence | null
  capReached: boolean
}

// Build diffs for the remaining (optimizable) slots only. lockedPast/skipped
// handling is done by the caller; this covers retained/replaced/removed/added.
export function buildRemainingDiffs(ctx: DiffContext): SlotDiff[] {
  const diffs: SlotDiff[] = []
  const proposedBySlot = new Map(ctx.proposed.slotDecisions.map((d) => [idKey(d.slotId), d]))

  const slotIds = new Set<string>()
  for (const d of ctx.proposed.slotDecisions) slotIds.add(idKey(d.slotId))
  for (const [k] of ctx.previousBySlot) slotIds.add(k)

  const orderedKeys = [...slotIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  for (const key of orderedKeys) {
    const decision = proposedBySlot.get(key)
    const prev = ctx.previousBySlot.get(key)
    if (decision === undefined) continue // slot not in the remaining set (locked/skipped)
    const proposedRecipeId = decision.chosenRecipeId
    const previousRecipeId = prev ? prev.recipeId : null
    const reasons: string[] = []
    let evidenceSource: SlotDiff['evidenceSource'] = 'none'

    let change: SlotDiff['change']
    if (previousRecipeId !== null && proposedRecipeId !== null && idKey(previousRecipeId) === idKey(proposedRecipeId)) {
      change = 'retained'
      reasons.push(`kept the previous recipe; urgency utilization ${decision.urgencyUtil}, purchase ${decision.purchaseDollarsString ?? 'unknown'}`)
      evidenceSource = 'proposedDecision'
    } else if (previousRecipeId !== null && proposedRecipeId !== null) {
      change = 'replaced'
    } else if (previousRecipeId !== null && proposedRecipeId === null) {
      change = 'removed'
    } else if (previousRecipeId === null && proposedRecipeId !== null) {
      change = 'added'
      reasons.push(`newly selected; urgency utilization ${decision.urgencyUtil}, purchase ${decision.purchaseDollarsString ?? 'unknown'}`)
      evidenceSource = 'proposedDecision'
    } else {
      change = 'retained' // both null: nothing scheduled before or now
      reasons.push('slot remained unfilled')
      evidenceSource = 'proposedDecision'
    }

    let incomplete = false
    if ((change === 'replaced' || change === 'removed') && previousRecipeId !== null) {
      // Evidence must come from actually evaluating the previous recipe against
      // the current remaining state, within the shared allowance.
      const ev = ctx.pinnedEvaluate(decision.slotId, previousRecipeId)
      if (ev === null) {
        incomplete = true
        reasons.push('cause not determined within the evaluation allowance (search capped); explanation is incomplete')
        evidenceSource = 'none'
      } else {
        evidenceSource = 'pinnedEvaluation'
        if (ev.dietaryBlocked) reasons.push('previous recipe now conflicts with a dietary constraint or lacks declared compatibility')
        if (ev.unavailable) reasons.push('previous recipe can no longer be covered from available inventory')
        // Only claim unaffordability when it is soundly determinable: not under a
        // capped search and not when an unknown price blocked the conclusion.
        if (ev.unaffordable && ev.unaffordableDeterminable) {
          reasons.push('previous recipe would require a purchase beyond the remaining budget')
        } else if (ev.unaffordable && !ev.unaffordableDeterminable) {
          incomplete = true
          reasons.push('previous recipe was not selected; affordability could not be confirmed (unknown price or capped search), so no definitive cause is claimed')
        }
        // Only claim a superior objective score when the search was not capped;
        // a capped search cannot prove the alternative is genuinely better.
        if (!ev.dietaryBlocked && !ev.unavailable && !(ev.unaffordable && ev.unaffordableDeterminable)) {
          if (ctx.capReached) {
            incomplete = true
            reasons.push('a different outcome was chosen, but the search was capped so a superior-score claim is not asserted')
          } else if (proposedRecipeId !== null) {
            reasons.push('a different recipe scored higher on the optimization objective')
          } else {
            reasons.push('slot left unfilled in the optimal within-bounds assignment')
          }
        }
      }
      if (ctx.capReached) incomplete = true
    }

    diffs.push({
      slotId: decision.slotId,
      date: decision.date,
      change,
      previousRecipeId,
      proposedRecipeId,
      reasons,
      incompleteDueToSearchCap: incomplete,
      evidenceSource,
    })
  }
  return diffs
}

// A pinned evaluation: optimize a single slot restricted to one recipe, sharing
// the remaining allowance via nodeCap. Interprets the resulting decision.
export function makePinnedEvaluator(
  base: OptimizerInput,
  slotDateById: Map<string, string>,
  slotServingsById: Map<string, number | undefined>,
  remainingAllowanceRef: { value: number },
): DiffContext['pinnedEvaluate'] {
  return (slotId, recipeId) => {
    if (remainingAllowanceRef.value <= 0) return null
    const date = slotDateById.get(String(slotId))
    if (date === undefined) return null
    const recipe = base.candidateRecipes.find((r) => String(r.recipeId) === String(recipeId))
    if (recipe === undefined) return null
    // Preserve the original slot's servings so the pinned evaluation matches the
    // quantities the real plan would require.
    const servings = slotServingsById.get(String(slotId))
    const single = optimizeMealPlan({
      ...base,
      slots: [{ slotId, date, servings }],
      candidateRecipes: [recipe],
      nodeCap: Math.max(1, remainingAllowanceRef.value),
    })
    remainingAllowanceRef.value -= single.nodesEvaluated
    const decision = single.slotDecisions.find((d) => String(d.slotId) === String(slotId))
    const chosen = decision?.chosenRecipeId ?? null
    const dietaryBlocked = (decision?.rejectedRecipes ?? []).some(
      (r) => String(r.recipeId) === String(recipeId) && (r.dietary === 'conflicting' || r.dietary === 'unknown'),
    )
    const shortfalls = decision?.shortfalls ?? []
    const unavailable = shortfalls.some((s) => s.reason === 'noInventoryNamed' || s.reason === 'incompatibleUnits')
    const isConfirmationAlt = single.confirmationAlternatives.some((a) => String(a.slotId) === String(slotId))
    const hasUnknownPrice =
      (decision?.hasUnpricedPurchase ?? false) ||
      single.confirmationAlternatives.some((a) => String(a.slotId) === String(slotId) && a.hasUnpricedPurchase)
    const unaffordable =
      chosen === null && (isConfirmationAlt || shortfalls.some((s) => s.reason === 'insufficientQuantity'))
    // Affordability is only soundly determinable when the single-slot search ran
    // to exhaustion and no unknown price was involved.
    const unaffordableDeterminable = single.optimalWithinBounds && !hasUnknownPrice
    return { context: 'pinnedEvaluation', dietaryBlocked, unavailable, unaffordable, unaffordableDeterminable }
  }
}
