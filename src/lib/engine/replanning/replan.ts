import { centsToString, dollarsToCents, optimizeMealPlan } from '../optimizer/index.ts'
import type { OptimizerInput, OptimizerSlot } from '../optimizer/index.ts'
import { parseUtcDate } from '../optimizer/constraints.ts'
import { computeUrgency } from '../urgency/index.ts'
import { buildRemainingDiffs, makePinnedEvaluator } from './diff.ts'
import { foldEvents } from './events.ts'
import { accountActualSpend } from './spend.ts'
import type {
  AuthoritativeState,
  PreviousAssignment,
  ReplanInput,
  ReplanInventoryBatch,
  ReplanResult,
  SlotDiff,
} from './types.ts'

const DEFAULT_NODE_CAP = 50000

function idKey(id: string | number | null): string {
  return id === null ? '\u0000null' : String(id)
}

// Recompute each batch's urgency projection against the CURRENT reference date,
// so stale scores and eligibility from the snapshot are never reused. When the
// batch carries storage/perishabilityHint, the full urgency engine runs; the
// date-driven fields (expired, daysLeft, eligible) are always refreshed.
function recomputeUrgency(
  batches: ReplanInventoryBatch[],
  referenceDate: string,
): ReplanInventoryBatch[] {
  return batches.map((b) => {
    const storage = b.storage ?? 'pantry'
    const hint = b.perishabilityHint ?? 1
    const result = computeUrgency(
      {
        itemId: b.itemId,
        name: b.ingredientName,
        quantity: b.quantity,
        unit: typeof b.unit === 'string' ? b.unit : 'piece',
        expiresOn: b.expiresOn,
        purchasedAt: b.purchasedAt ?? null,
        storage,
        perishabilityHint: hint,
      },
      referenceDate,
    )
    return {
      ...b,
      urgency: {
        score: result.score,
        eligible: result.eligible,
        requiresConfirmation: result.requiresConfirmation,
        expired: result.expired,
        daysLeft: result.daysLeft ?? null,
      },
    }
  })
}

export function replan(input: ReplanInput): ReplanResult {
  const warnings: string[] = []
  const nodeCap =
    typeof input.nodeCap === 'number' && Number.isInteger(input.nodeCap) && input.nodeCap >= 1
      ? input.nodeCap
      : DEFAULT_NODE_CAP

  const refDate = parseUtcDate(input.referenceDate)

  // 1. Fold events deterministically onto the authoritative snapshot.
  const fold = foldEvents(input.snapshot.batches, input.snapshot.processedEvents, input.profile, input.events, {
    lastBudgetChangeAt: input.priorState?.lastBudgetChangeAt ?? null,
    lastBudgetEventId: input.priorState?.lastBudgetEventId ?? null,
    lastDietaryChangeAt: input.priorState?.lastDietaryChangeAt ?? null,
    lastDietaryEventId: input.priorState?.lastDietaryEventId ?? null,
  })
  warnings.push(...fold.warnings)

  // 2. Actual spend accounting (period-scoped, actuals only).
  const spend = accountActualSpend(input.completedOutcomes, input.otherActualSpendDollarsString)
  warnings.push(...spend.warnings)

  const baseBudgetDollars = fold.budgetChanged && fold.newBudgetDollars !== null ? fold.newBudgetDollars : input.profile.budgetAmount
  const budgetCents = dollarsToCents(baseBudgetDollars) ?? BigInt('0')

  let overspent = false
  let overspendCents = BigInt('0')
  let overspendIsMinimum = false
  let remainingBudgetCents: bigint | null
  let remainingBudgetKnown: boolean
  if (!spend.lockedSpendKnown || spend.lockedSpendCents === null) {
    remainingBudgetCents = null
    remainingBudgetKnown = false
    // Even when the exact total is unknown, a KNOWN lower bound that already
    // exceeds the budget confirms overspending. Report it with the minimum
    // amount while preserving uncertainty about the true total.
    if (spend.knownLowerBoundCents > budgetCents) {
      overspent = true
      overspendCents = spend.knownLowerBoundCents - budgetCents
      overspendIsMinimum = true
    }
  } else {
    if (spend.lockedSpendCents > budgetCents) {
      overspent = true
      overspendCents = spend.lockedSpendCents - budgetCents
      remainingBudgetCents = BigInt('0')
    } else {
      remainingBudgetCents = budgetCents - spend.lockedSpendCents
    }
    remainingBudgetKnown = true
  }

  // 3. Classify slots: completed, elapsed-unrecorded, skipped, remaining.
  const completedSlotIds = new Set(input.completedOutcomes.map((o) => idKey(o.slotId)))
  // Skipped slots persist across replans: union this batch's skips with any
  // carried forward in priorState.
  const priorSkipped = input.priorState?.skippedSlotIds ?? []
  const allSkipped = [...new Set([...priorSkipped.map(idKey), ...fold.skippedSlotIds.map(idKey)])]
  const skippedSlotIds = new Set(allSkipped)
  const previousBySlot = new Map<string, PreviousAssignment>()
  for (const a of input.previousPlan.assignments) previousBySlot.set(idKey(a.slotId), a)

  const lockedSlots: ReplanResult['lockedSlots'] = []
  const unrecordedElapsedSlots: ReplanResult['unrecordedElapsedSlots'] = []
  const skippedSlots: ReplanResult['skippedSlots'] = []
  const remainingSlots: OptimizerSlot[] = []
  const slotDateById = new Map<string, string>()

  for (const s of input.previousPlan.slots) {
    const key = idKey(s.slotId)
    slotDateById.set(key, s.date)
    const prev = previousBySlot.get(key)
    const recipeId = prev ? prev.recipeId : null
    const d = parseUtcDate(s.date)
    const isPast = refDate !== null && d !== null && d.getTime() < refDate.getTime()
    if (completedSlotIds.has(key)) {
      lockedSlots.push({ slotId: s.slotId, date: s.date, recipeId })
    } else if (skippedSlotIds.has(key) && input.rescheduleSkipped !== true) {
      skippedSlots.push({ slotId: s.slotId, date: s.date })
    } else if (isPast) {
      unrecordedElapsedSlots.push({ slotId: s.slotId, date: s.date, recipeId })
    } else {
      remainingSlots.push({ slotId: s.slotId, date: s.date, servings: s.servings })
    }
  }

  // 4. Optimize the remaining horizon against current state and remaining budget.
  const workingBudgetDollars = remainingBudgetKnown && remainingBudgetCents !== null
    ? Number(centsToString(remainingBudgetCents))
    : 0
  const stabilityHint: Record<string, string | number> = {}
  for (const s of remainingSlots) {
    const prev = previousBySlot.get(idKey(s.slotId))
    if (prev && prev.recipeId !== null) stabilityHint[idKey(s.slotId)] = prev.recipeId
  }

  // Recompute urgency against the current reference date so no stale score or
  // eligibility is reused; then optimize against the refreshed inventory.
  const refreshedInventory = recomputeUrgency(fold.currentInventory, input.referenceDate)

  const baseOptimizerInput: OptimizerInput = {
    profile: { ...fold.profile, budgetAmount: workingBudgetDollars, budgetPeriod: input.profile.budgetPeriod },
    slots: remainingSlots,
    candidateRecipes: input.candidateRecipes,
    inventory: refreshedInventory,
    priceBook: input.priceBook,
    referenceDate: input.referenceDate,
    nodeCap,
  }
  const proposed = optimizeMealPlan({ ...baseOptimizerInput, stabilityHint })

  // 5. Shared allowance: evidence evaluations consume what optimization left.
  const initialAllowance = Math.max(0, nodeCap - proposed.nodesEvaluated)
  const remainingAllowanceRef = { value: initialAllowance }
  const capReached = !proposed.optimalWithinBounds
  const slotServingsById = new Map<string, number | undefined>()
  for (const s of remainingSlots) slotServingsById.set(idKey(s.slotId), s.servings)
  const pinnedEvaluate = makePinnedEvaluator(baseOptimizerInput, slotDateById, slotServingsById, remainingAllowanceRef)

  const remainingPrevBySlot = new Map<string, PreviousAssignment>()
  for (const s of remainingSlots) {
    const prev = previousBySlot.get(idKey(s.slotId))
    if (prev) remainingPrevBySlot.set(idKey(s.slotId), prev)
  }
  const remainingDiffs = buildRemainingDiffs({
    referenceDate: input.referenceDate,
    proposed,
    previousBySlot: remainingPrevBySlot,
    pinnedEvaluate,
    capReached,
  })

  // Diffs for locked/skipped slots.
  const diffs: SlotDiff[] = []
  for (const l of lockedSlots) {
    diffs.push({ slotId: l.slotId, date: l.date, change: 'lockedPast', previousRecipeId: l.recipeId, proposedRecipeId: l.recipeId, reasons: ['completed meal; preserved and not re-optimized'], incompleteDueToSearchCap: false, evidenceSource: 'none' })
  }
  for (const u of unrecordedElapsedSlots) {
    diffs.push({ slotId: u.slotId, date: u.date, change: 'lockedPast', previousRecipeId: u.recipeId, proposedRecipeId: u.recipeId, reasons: ['elapsed slot with no recorded outcome; preserved as past, not assumed completed'], incompleteDueToSearchCap: false, evidenceSource: 'none' })
  }
  for (const sk of skippedSlots) {
    const prev = previousBySlot.get(idKey(sk.slotId))
    diffs.push({ slotId: sk.slotId, date: sk.date, change: 'removed', previousRecipeId: prev ? prev.recipeId : null, proposedRecipeId: null, reasons: ['explicitly skipped by the user; not refilled (set rescheduleSkipped to refill)'], incompleteDueToSearchCap: false, evidenceSource: 'event' })
  }
  diffs.push(...remainingDiffs)

  let retainedCount = 0
  let replacedCount = 0
  let removedCount = 0
  let addedCount = 0
  for (const d of remainingDiffs) {
    if (d.change === 'retained' && d.proposedRecipeId !== null) retainedCount += 1
    else if (d.change === 'replaced') replacedCount += 1
    else if (d.change === 'removed') removedCount += 1
    else if (d.change === 'added') addedCount += 1
  }
  removedCount += skippedSlots.length

  const withinBudgetOverall = remainingBudgetKnown && !overspent && proposed.withinBudget

  if (fold.invalidConsumption) warnings.push('one or more consumption events were rejected; see details')
  if (!remainingBudgetKnown) warnings.push('actual spend is unknown; future optimized against a zero working budget and overall budget compliance is uncertain')
  if (overspent) warnings.push('historical actual spend exceeds the budget; overall budget is not compliant regardless of the proposed future plan')

  // Persist the merged skipped set and carry prior ordering metadata when this
  // batch did not supersede it, so state survives across separate replan calls.
  const persistedSkipped = [...new Set([...priorSkipped, ...fold.skippedSlotIds].map((s) => idKey(s)))]
    .map((k) => {
      const orig = [...priorSkipped, ...fold.skippedSlotIds].find((s) => idKey(s) === k)
      return orig as string | number
    })
  const totalNodesEvaluated = proposed.nodesEvaluated + (initialAllowance - remainingAllowanceRef.value)

  if (overspent && overspendIsMinimum) warnings.push('known actual spend already exceeds the budget; confirmed overspending by at least the reported minimum, exact total still unknown')

  const authoritativeState: AuthoritativeState = {
    snapshotVersion: input.snapshot.snapshotVersion + 1,
    currentInventory: refreshedInventory,
    profile: { ...fold.profile, budgetAmount: baseBudgetDollars, budgetPeriod: input.profile.budgetPeriod },
    skippedSlotIds: persistedSkipped,
    nextProcessedEvents: fold.nextProcessedEvents,
    // foldEvents already seeds from priorState, so these reflect the latest
    // setting across replans and cannot regress to an older event.
    lastBudgetChangeAt: fold.lastBudgetChangeAt,
    lastDietaryChangeAt: fold.lastDietaryChangeAt,
    lastBudgetEventId: fold.lastBudgetEventId,
    lastDietaryEventId: fold.lastDietaryEventId,
  }

  return {
    proposedPlan: proposed,
    lockedSlots,
    unrecordedElapsedSlots,
    skippedSlots,
    diffs,
    remainingBudgetDollarsString: remainingBudgetCents === null ? null : centsToString(remainingBudgetCents),
    remainingBudgetKnown,
    lockedSpendDollarsString: spend.lockedSpendCents === null ? null : centsToString(spend.lockedSpendCents),
    overspent,
    overspendDollarsString: overspent ? centsToString(overspendCents) : null,
    overspendIsMinimum,
    withinBudgetOverall,
    retainedCount,
    replacedCount,
    removedCount,
    addedCount,
    stabilityApplied: proposed.stabilityApplied,
    appliedEventIds: fold.appliedEventIds,
    conflictingEventIds: fold.conflictingEventIds,
    supersededEventIds: fold.supersededEventIds,
    totalNodesEvaluated,
    authoritativeState,
    projected: {
      urgencyUtil: proposed.projectedUrgencyUtil,
      savingsDollarsString: proposed.projectedSavingsDollarsString,
      savingsComplete: proposed.projectedSavingsComplete,
      wastePreventedEstimate: proposed.wastePreventedEstimate,
    },
    measuredNote: 'projected figures are estimates; measured outcomes come only from recorded consumption and actual spend, not from this proposal',
    warnings,
    explanation:
      `replanned ${remainingSlots.length} remaining slot(s): ${retainedCount} retained, ${replacedCount} replaced, ${removedCount} removed, ${addedCount} added` +
      (overspent ? '; historical overspend present' : '') +
      (!remainingBudgetKnown ? '; remaining budget unknown' : '') +
      (!proposed.optimalWithinBounds ? '; search capped, some explanations may be incomplete' : ''),
  }
}
