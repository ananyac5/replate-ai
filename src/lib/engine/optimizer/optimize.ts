import { allocateIngredients } from '../allocation/index.ts'
import type {
  AllocationLine,
  AllocationShortfall,
  InventoryBatch,
  MealSlot,
  Recipe,
  SimulatedBalance,
} from '../allocation/index.ts'
import { milliFromNumber } from '../allocation/rational.ts'
import { dietaryCompatibility, freshForSlot, parseUtcDate, periodDays } from './constraints.ts'
import { centsToString, dollarsToCents } from './money.ts'
import { buildPriceIndex, priceShortage } from './pricing.ts'
import type {
  CandidateRecipe,
  ConfirmedInventoryBatch,
  OptimizedPlan,
  OptimizerInput,
  OptimizerSlot,
  RejectedRecipe,
  SlotDecision,
} from './types.ts'

const DEFAULT_NODE_CAP = 50000

interface EvaluatedSlotRecipe {
  recipeId: string | number
  lines: AllocationLine[]
  shortfalls: AllocationShortfall[]
  purchaseCents: bigint | null
  hasUnpricedPurchase: boolean
  urgencyUtil: number
  balancesDelta: Map<string, bigint> // itemId -> consumed milli in this choice
}

function idKey(id: string | number): string {
  return String(id)
}

// Dimensionless urgency utilization: for each batch consumed, the fraction of
// its original quantity consumed times its urgency score, summed. Fractions and
// scores are dimensionless, so no incompatible measurement quantities are added.
// Limitation: a batch half-consumed at score 80 contributes the same as a
// different batch half-consumed at score 80 regardless of physical size; the
// metric ranks rescue effort, not nutritional or mass-weighted value.
function urgencyUtilFromBalances(
  lines: AllocationLine[],
  batchOriginalMilli: Map<string, bigint>,
  batchScore: Map<string, number>,
): number {
  const consumedByBatch = new Map<string, bigint>()
  for (const line of lines) {
    const key = idKey(line.batchItemId)
    const milli = BigInt(Math.round(line.allocatedQuantity * 1000))
    consumedByBatch.set(key, (consumedByBatch.get(key) ?? BigInt('0')) + milli)
  }
  let total = 0
  for (const [key, consumed] of consumedByBatch) {
    const original = batchOriginalMilli.get(key)
    const score = batchScore.get(key)
    if (original === undefined || original <= BigInt('0') || score === undefined) continue
    const fraction = Number(consumed) / Number(original)
    total += fraction * score
  }
  return Math.round(total * 1000) / 1000
}

export function optimizeMealPlan(input: OptimizerInput): OptimizedPlan {
  const warnings: string[] = []

  // The node cap must be a finite positive integer when supplied. A non-integer
  // or non-positive value is rejected (an explicit invalid request), while an
  // absent cap falls back to the default.
  if (input.nodeCap !== undefined) {
    if (
      typeof input.nodeCap !== 'number' ||
      !Number.isFinite(input.nodeCap) ||
      !Number.isInteger(input.nodeCap) ||
      input.nodeCap < 1
    ) {
      return emptyPlan('nodeCap must be a finite positive integer', BigInt('0'), warnings)
    }
  }
  const nodeCap = input.nodeCap ?? DEFAULT_NODE_CAP

  const budgetCentsOrNull = dollarsToCents(input.profile.budgetAmount)
  if (budgetCentsOrNull === null) {
    return emptyPlan('invalid budget amount', BigInt('0'), warnings)
  }
  const budgetCents: bigint = budgetCentsOrNull
  if (input.profile.budgetPeriod !== 'weekly' && input.profile.budgetPeriod !== 'monthly') {
    return emptyPlan('invalid budget period', budgetCents, warnings)
  }
  const household = input.profile.householdSize
  if (!Number.isInteger(household) || household < 1) {
    return emptyPlan('invalid household size', budgetCents, warnings)
  }

  // Validate the planning horizon from ACTUAL slot dates against the reference
  // date and the budget period, not the slot count. A horizon that spans more
  // days than the budget period covers is rejected, because a weekly budget must
  // not silently fund an arbitrary span of days.
  const refDateOrNull = parseUtcDate(input.referenceDate)
  if (refDateOrNull === null) {
    return emptyPlan('invalid reference date', budgetCents, warnings)
  }
  const refDate: Date = refDateOrNull
  const allowedDays = periodDays(input.profile.budgetPeriod)
  const slotDates: Date[] = []
  for (const s of input.slots) {
    const d = parseUtcDate(s.date)
    if (d === null) continue // malformed slot dates are handled per slot later
    slotDates.push(d)
  }
  const explicit = input.planHorizonDays
  if (typeof explicit === 'number' && (!Number.isFinite(explicit) || explicit <= 0)) {
    return emptyPlan('invalid planHorizonDays', budgetCents, warnings)
  }
  if (slotDates.length > 0) {
    const maxDate = slotDates.reduce((a, b) => (a.getTime() >= b.getTime() ? a : b))
    // The horizon is anchored directly to referenceDate: the window runs from
    // referenceDate (day 1) through the latest future slot date. A single slot
    // far beyond the period is rejected even though its own span is one day.
    // Past-only slot dates give a horizon of 0 and are allowed (nothing to fund
    // forward); a warning is emitted instead.
    const horizonFromRef =
      maxDate.getTime() < refDate.getTime()
        ? 0
        : Math.floor((maxDate.getTime() - refDate.getTime()) / 86_400_000) + 1
    const effectiveHorizon = typeof explicit === 'number' ? explicit : horizonFromRef
    if (effectiveHorizon > allowedDays || horizonFromRef > allowedDays) {
      return emptyPlan(
        `planning horizon (${Math.max(effectiveHorizon, horizonFromRef)} days from the reference date to the latest slot) exceeds the ${input.profile.budgetPeriod} budget period (${allowedDays} days)`,
        budgetCents,
        warnings,
      )
    }
    if (maxDate.getTime() < refDate.getTime()) {
      warnings.push('all slot dates precede the reference date')
    }
  } else if (typeof explicit === 'number' && explicit > allowedDays) {
    return emptyPlan(
      `planning horizon (${explicit} days) exceeds the ${input.profile.budgetPeriod} budget period (${allowedDays} days)`,
      budgetCents,
      warnings,
    )
  }

  const priceIndex = buildPriceIndex(input.priceBook)

  // --- Input validation: duplicates, malformed quantities, invalid servings,
  // empty requirements. Invalid entries are dropped with a meaningful warning
  // rather than throwing or being silently accepted. ---
  const seenRecipeIds = new Set<string>()
  const validRecipes: CandidateRecipe[] = []
  for (const r of input.candidateRecipes) {
    const key = idKey(r.recipeId)
    if (seenRecipeIds.has(key)) {
      warnings.push(`duplicate recipeId ${key} ignored`)
      continue
    }
    seenRecipeIds.add(key)
    if (!Array.isArray(r.ingredients) || r.ingredients.length === 0) {
      warnings.push(`recipe ${key} has no ingredient requirements; excluded`)
      continue
    }
    validRecipes.push(r)
  }

  const seenSlotIds = new Set<string>()
  const validSlots: OptimizerSlot[] = []
  for (const s of input.slots) {
    const key = idKey(s.slotId)
    if (seenSlotIds.has(key)) {
      warnings.push(`duplicate slotId ${key} ignored`)
      continue
    }
    seenSlotIds.add(key)
    if (s.servings !== undefined) {
      const ms = dollarsToCents(s.servings) // reuse exact 2-decimal parse for a positive multiplier
      if (typeof s.servings !== 'number' || !Number.isFinite(s.servings) || s.servings <= 0 || ms === null) {
        warnings.push(`slot ${key} has an invalid servings multiplier; excluded`)
        continue
      }
    }
    validSlots.push(s)
  }

  const seenBatchIds = new Set<string>()
  const validInventory: ConfirmedInventoryBatch[] = []
  for (const b of input.inventory) {
    const key = idKey(b.itemId)
    if (seenBatchIds.has(key)) {
      warnings.push(`duplicate inventory itemId ${key} ignored`)
      continue
    }
    seenBatchIds.add(key)
    const milli = milliFromNumber(b.quantity)
    if (milli === null || milli < BigInt('0')) {
      warnings.push(`inventory batch ${key} has a malformed or negative quantity; excluded`)
      continue
    }
    validInventory.push(b)
  }

  const recipesById = new Map<string, CandidateRecipe>()
  for (const r of validRecipes) recipesById.set(idKey(r.recipeId), r)

  const batchOriginalMilli = new Map<string, bigint>()
  const batchScore = new Map<string, number>()
  for (const b of validInventory) {
    batchOriginalMilli.set(idKey(b.itemId), milliFromNumber(b.quantity) as bigint)
    batchScore.set(idKey(b.itemId), b.urgency?.score ?? 0)
  }

  const orderedSlots = [...validSlots].sort((a, b) =>
    a.date !== b.date ? (a.date < b.date ? -1 : 1) : idKey(a.slotId) < idKey(b.slotId) ? -1 : 1,
  )

  // Remaining inventory as a mutable milli map, rebuilt per candidate evaluation
  // from a snapshot so evaluations never contaminate each other.
  const baseRemaining = new Map<string, bigint>()
  for (const b of validInventory) baseRemaining.set(idKey(b.itemId), milliFromNumber(b.quantity) as bigint)

  function evaluate(
    slotIndex: number,
    recipe: CandidateRecipe,
    remaining: Map<string, bigint>,
  ): EvaluatedSlotRecipe | { rejected: RejectedRecipe } {
    const slot = orderedSlots[slotIndex]
    // Reject past and malformed slot dates before any allocation runs.
    const slotDate = parseUtcDate(slot.date)
    if (slotDate === null) {
      return { rejected: { recipeId: recipe.recipeId, reason: `slot date "${slot.date}" is not a valid calendar date` } }
    }
    if (slotDate.getTime() < refDate.getTime()) {
      return { rejected: { recipeId: recipe.recipeId, reason: `slot date ${slot.date} precedes the reference date ${input.referenceDate}` } }
    }
    const diet = dietaryCompatibility(
      input.profile.dietaryConstraints,
      recipe.conflictsWith,
      recipe.compatibleWith,
    )
    if (diet === 'conflicting') {
      return {
        rejected: {
          recipeId: recipe.recipeId,
          reason: `recipe conflicts with dietary constraint(s): ${input.profile.dietaryConstraints.join(', ')}`,
          dietary: diet,
        },
      }
    }
    // When dietary constraints exist, a recipe that does not explicitly declare
    // compatibility with all of them is excluded from automatic recommendation.
    // It is never silently allocated and never claimed safe; the caller may
    // confirm it manually.
    if (diet === 'unknown') {
      return {
        rejected: {
          recipeId: recipe.recipeId,
          reason: `recipe does not declare compatibility with all dietary constraints (${input.profile.dietaryConstraints.join(', ')}); excluded from automatic recommendation pending user confirmation`,
          dietary: diet,
        },
      }
    }
    // Build eligible batches for this slot: date-fresh, with remaining > 0.
    const batches: InventoryBatch[] = []
    for (const b of validInventory) {
      const key = idKey(b.itemId)
      const rem = remaining.get(key) ?? BigInt('0')
      if (rem <= BigInt('0')) continue
      if (!freshForSlot(b.expiresOn, slot.date)) continue
      batches.push({ ...b, quantity: Number(rem) / 1000 })
    }
    const servings = slot.servings ?? input.profile.householdSize
    const allocRecipe: Recipe = {
      recipeId: recipe.recipeId,
      title: recipe.title,
      ingredients: recipe.ingredients,
    }
    const allocSlot: MealSlot = { slotId: slot.slotId, date: slot.date, recipeId: recipe.recipeId, servings }
    const result = allocateIngredients([allocRecipe], [allocSlot], batches)

    let purchaseCents: bigint | null = BigInt('0')
    let hasUnpriced = false
    for (const sf of result.shortfalls) {
      if (sf.reason === 'invalidRequirement') {
        return {
          rejected: {
            recipeId: recipe.recipeId,
            reason: `recipe requirement "${sf.displayName || sf.ingredientKey}" is invalid (${sf.explanation})`,
          },
        }
      }
      const priced = priceShortage(priceIndex, sf.ingredientKey, sf.missingQuantity, sf.requirementUnit, sf.exactResidual)
      if (priced === null) {
        hasUnpriced = true
        purchaseCents = null
      } else if (purchaseCents !== null) {
        purchaseCents += priced
      }
    }

    const balancesDelta = new Map<string, bigint>()
    for (const line of result.lines) {
      const key = idKey(line.batchItemId)
      balancesDelta.set(key, (balancesDelta.get(key) ?? BigInt('0')) + BigInt(Math.round(line.allocatedQuantity * 1000)))
    }
    const urgencyUtil = urgencyUtilFromBalances(result.lines, batchOriginalMilli, batchScore)
    return {
      recipeId: recipe.recipeId,
      lines: result.lines,
      shortfalls: result.shortfalls,
      purchaseCents,
      hasUnpricedPurchase: hasUnpriced,
      urgencyUtil,
      balancesDelta,
    }
  }

  // Authoritative lexicographic objective, maximize in order:
  //   1. hard feasibility (within budget, no unpriced purchase) — filter, not score
  //   2. max filled slots
  //   3. max urgency-weighted rescue (dimensionless utilization)
  //   4. min additional spend (cents)
  //   5. deterministic tie-break by chosen-recipe id sequence
  interface Assignment {
    chosen: Array<EvaluatedSlotRecipe | null>
    filled: number           // feasibly filled slots (fully-priced, in-budget)
    urgency: number
    spend: bigint            // sum of priced purchases (cents); always ≤ budget
    retained: number         // slots whose chosen recipe matches the stability hint
  }
  const stabilityHint = input.stabilityHint ?? {}
  const hasHint = Object.keys(stabilityHint).length > 0
  // Flagged per-slot alternatives: a slot for which every candidate recipe would
  // require an unpriced purchase or push spend over budget. Collected separately
  // so they never enter the primary feasible search.
  const confirmationBySlot = new Map<string, EvaluatedSlotRecipe>()

  // Authoritative lexicographic objective for the PRIMARY plan (maximize in order):
  //   1. hard feasibility — within budget AND no confirmation-required purchase.
  //      Dietary-conflicting recipes are filtered out before scoring, and the
  //      search only ever extends a path with feasible, fully-priced, in-budget
  //      choices, so every assignment it scores is already feasible.
  //   2. maximum feasible meal coverage (feasibly filled slots).
  //   3. maximum urgency-weighted ingredient utilization (dimensionless).
  //   4. minimum additional grocery spending (cents).
  //   5. deterministic tie-break on the chosen-recipe id sequence.
  // A feasible plan can always leave an unaffordable or unpriced slot empty, so
  // the primary plan is always feasible. Unpriced and over-budget slot-fills are
  // recorded separately as confirmation alternatives and never displace it, so a
  // feasible partial plan always outranks an infeasible fuller one.
  //   5. retention tie-break: prefer assignments matching the stability hint
  //      (more retained slots), strictly after spend and before id ordering.
  //   6. deterministic tie-break on the chosen-recipe id sequence.
  function better(a: Assignment, b: Assignment | null): boolean {
    if (b === null) return true
    if (a.filled !== b.filled) return a.filled > b.filled
    if (a.urgency !== b.urgency) return a.urgency > b.urgency
    if (a.spend !== b.spend) return a.spend < b.spend
    if (a.retained !== b.retained) return a.retained > b.retained
    const as = a.chosen.map((c) => (c ? idKey(c.recipeId) : '-')).join(',')
    const bs = b.chosen.map((c) => (c ? idKey(c.recipeId) : '-')).join(',')
    return as < bs
  }
  // Companion comparator WITHOUT the retention tie-break, used to detect whether
  // retention demonstrably changed the winner (stabilityApplied).
  function betterNoRetention(a: Assignment, b: Assignment | null): boolean {
    if (b === null) return true
    if (a.filled !== b.filled) return a.filled > b.filled
    if (a.urgency !== b.urgency) return a.urgency > b.urgency
    if (a.spend !== b.spend) return a.spend < b.spend
    const as = a.chosen.map((c) => (c ? idKey(c.recipeId) : '-')).join(',')
    const bs = b.chosen.map((c) => (c ? idKey(c.recipeId) : '-')).join(',')
    return as < bs
  }

  let nodesEvaluated = 0
  let capHit = false
  let best: Assignment | null = null
  let bestNoRetention: Assignment | null = null
  const sortedRecipeIds = [...validRecipes]
    .map((r) => idKey(r.recipeId))
    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))

  // Bounded depth-first search over slot assignments. Each path tracks its own
  // remaining-inventory snapshot and accumulated spend, so no pruning relies on
  // an inadmissible bound: the search is a straightforward bounded enumeration
  // that records the lexicographically best complete assignment. When the node
  // cap is reached, it returns the best complete assignment found so far.
  function scoreLeaf(
    chosen: Array<EvaluatedSlotRecipe | null>,
    spend: bigint,
  ): Assignment {
    let filled = 0
    let urgency = 0
    let retained = 0
    chosen.forEach((c, i) => {
      if (c === null) return
      urgency += c.urgencyUtil
      filled += 1
      const slotKey = idKey(orderedSlots[i].slotId)
      const hinted = stabilityHint[slotKey]
      if (hinted !== undefined && idKey(hinted) === idKey(c.recipeId)) retained += 1
    })
    return { chosen: [...chosen], filled, urgency, spend, retained }
  }

  // The primary search extends a path only with FEASIBLE options: a recipe whose
  // purchases are fully priced and whose cumulative spend stays within budget.
  // Unpriced or over-budget fills are recorded as confirmation alternatives and
  // never become part of a scored assignment, so the primary plan is always
  // feasible and a feasible partial plan always outranks an infeasible fuller one.
  // Score a (possibly partial) prefix as a complete assignment by leaving every
  // not-yet-decided slot unfilled. Unfilled slots are always feasible, so this
  // is a valid candidate. Scoring prefixes keeps a FEASIBLE incumbent current
  // throughout the search, so a cap that truncates before a full leaf is reached
  // still returns the best feasible evaluated choices rather than the empty seed.
  // It adds no candidate evaluations (it only reuses already-evaluated choices).
  function nextSpendOf(spend: bigint, option: EvaluatedSlotRecipe): bigint {
    return option.purchaseCents === null ? spend : spend + option.purchaseCents
  }

  function consider(chosen: Array<EvaluatedSlotRecipe | null>, spend: bigint): void {
    const padded =
      chosen.length === orderedSlots.length
        ? chosen
        : [...chosen, ...orderedSlots.slice(chosen.length).map(() => null)]
    const candidate = scoreLeaf(padded, spend)
    if (better(candidate, best)) best = candidate
    if (betterNoRetention(candidate, bestNoRetention)) bestNoRetention = candidate
  }

  function search(
    slotIndex: number,
    remaining: Map<string, bigint>,
    chosen: Array<EvaluatedSlotRecipe | null>,
    spend: bigint,
  ): void {
    // Record the current prefix as a feasible incumbent before descending, so
    // progress is preserved even if the cap halts the search mid-branch.
    consider(chosen, spend)
    if (capHit) return
    if (slotIndex === orderedSlots.length) return
    const options: Array<EvaluatedSlotRecipe | null> = [null]
    for (const rid of sortedRecipeIds) {
      // Strictly enforce the cap BEFORE spending an evaluation.
      if (nodesEvaluated >= nodeCap) {
        capHit = true
        break
      }
      const recipe = recipesById.get(rid) as CandidateRecipe
      const evaluated = evaluate(slotIndex, recipe, remaining)
      nodesEvaluated += 1
      if ('rejected' in evaluated) continue
      const wouldSpend = evaluated.purchaseCents === null ? null : spend + evaluated.purchaseCents
      if (evaluated.hasUnpricedPurchase || wouldSpend === null || wouldSpend > budgetCents) {
        // Not feasible for the primary plan; flagged alternatives are computed in
        // a deterministic post-pass against the winning plan's leftover inventory.
        continue
      }
      options.push(evaluated)
      // Record this feasible choice as an incumbent prefix immediately, so a
      // just-evaluated feasible meal improves the incumbent even if the cap
      // halts the search before this branch is descended. No extra evaluations.
      consider([...chosen, evaluated], nextSpendOf(spend, evaluated))
    }
    for (const option of options) {
      if (option === null) {
        search(slotIndex + 1, remaining, [...chosen, null], spend)
      } else {
        const next = new Map(remaining)
        for (const [k, v] of option.balancesDelta) next.set(k, (next.get(k) ?? BigInt('0')) - v)
        const nextSpend = option.purchaseCents === null ? spend : spend + option.purchaseCents
        search(slotIndex + 1, next, [...chosen, option], nextSpend)
      }
      if (capHit) break
    }
  }

  // Seed with the all-empty assignment: it is always feasible (zero purchase,
  // within any non-negative budget), so a feasible fallback exists even when the
  // node cap (e.g. nodeCap=1) halts the search before any filled leaf is scored.
  best = { chosen: orderedSlots.map(() => null), filled: 0, urgency: 0, spend: BigInt('0'), retained: 0 }
  bestNoRetention = best

  search(0, new Map(baseRemaining), [], BigInt('0'))

  // Retention demonstrably changed the winner only when a hint was supplied and
  // the retention-aware winner differs from the no-retention winner.
  const stabilityApplied =
    hasHint &&
    best.chosen.map((c) => (c ? idKey(c.recipeId) : '-')).join(',') !==
      (bestNoRetention as Assignment).chosen.map((c) => (c ? idKey(c.recipeId) : '-')).join(',')

  const searchExhausted = !capHit
  // Optimal within bounds only when the search space was fully enumerated.
  const optimalWithinBounds = searchExhausted

  // Post-pass: for each slot the winning plan left empty, re-evaluate the best
  // recipe against the plan's leftover inventory and remaining budget. If that
  // fill would be unpriced or over the remaining budget, record it as a flagged
  // alternative. This ties alternatives to the actual chosen plan deterministically.
  const bestChosen = best as Assignment
  const leftover = new Map(baseRemaining)
  for (const c of bestChosen.chosen) {
    if (c === null) continue
    for (const [k, v] of c.balancesDelta) leftover.set(k, (leftover.get(k) ?? BigInt('0')) - v)
  }
  const remainingBudget = budgetCents - bestChosen.spend
  // Post-processing evaluations count against the node cap too, so nodesEvaluated
  // reflects total allocation work and the cap bounds the whole computation.
  bestChosen.chosen.forEach((choice, i) => {
    if (choice !== null) return
    const slotKey = idKey(orderedSlots[i].slotId)
    let flagged: EvaluatedSlotRecipe | null = null
    for (const rid of sortedRecipeIds) {
      if (nodesEvaluated >= nodeCap) break
      const recipe = recipesById.get(rid) as CandidateRecipe
      const evaluated = evaluate(i, recipe, leftover)
      nodesEvaluated += 1
      if ('rejected' in evaluated) continue
      const feasibleHere =
        !evaluated.hasUnpricedPurchase &&
        evaluated.purchaseCents !== null &&
        evaluated.purchaseCents <= remainingBudget
      if (feasibleHere) continue // a feasible fill here would have been chosen; skip
      if (flagged === null || evaluated.urgencyUtil > flagged.urgencyUtil) flagged = evaluated
    }
    if (flagged !== null) confirmationBySlot.set(slotKey, flagged)
  })

  // Rejection explanations are collected LAST, so optimization never loses its
  // compute allowance to explanation gathering. They respect the remaining cap
  // and count into nodesEvaluated; if the cap is exhausted, explanations are
  // simply incomplete while the best feasible assignment is already preserved.
  const rejectionsBySlot = new Map<string, RejectedRecipe[]>()
  orderedSlots.forEach((s, i) => {
    const rejected: RejectedRecipe[] = []
    for (const rid of sortedRecipeIds) {
      if (nodesEvaluated >= nodeCap) {
        capHit = true
        break
      }
      const recipe = recipesById.get(rid) as CandidateRecipe
      const evaluated = evaluate(i, recipe, baseRemaining)
      nodesEvaluated += 1
      if ('rejected' in evaluated) rejected.push(evaluated.rejected)
    }
    rejectionsBySlot.set(idKey(s.slotId), rejected)
  })

  return buildPlan(input, best, budgetCents, batchOriginalMilli, confirmationBySlot, rejectionsBySlot, orderedSlots, validInventory, {
    nodesEvaluated,
    searchExhausted,
    optimalWithinBounds,
    stabilityApplied,
    warnings,
  })
}

function emptyPlan(reason: string, budgetCents: bigint, warnings: string[]): OptimizedPlan {
  return {
    feasible: false,
    requiresConfirmation: false,
    slotDecisions: [],
    totalPurchaseDollarsString: null,
    budgetDollarsString: centsToString(budgetCents),
    withinBudget: false,
    projectedUrgencyUtil: 0,
    projectedSavingsDollarsString: null,
    projectedSavingsComplete: false,
    wastePreventedEstimate: { batchesFullyConsumed: 0, note: 'estimate only; not a measured outcome' },
    balances: [],
    optimalWithinBounds: false,
    searchExhausted: true,
    nodesEvaluated: 0,
    confirmationAlternatives: [],
    stabilityApplied: false,
    warnings: [...warnings, reason],
    explanation: reason,
  }
}

interface BuildMeta {
  nodesEvaluated: number
  searchExhausted: boolean
  optimalWithinBounds: boolean
  stabilityApplied: boolean
  warnings: string[]
}

function buildPlan(
  input: OptimizerInput,
  best: {
    chosen: Array<EvaluatedSlotRecipe | null>
    filled: number
    urgency: number
    spend: bigint
  },
  budgetCents: bigint,
  batchOriginalMilli: Map<string, bigint>,
  confirmationBySlot: Map<string, EvaluatedSlotRecipe>,
  rejectionsBySlot: Map<string, RejectedRecipe[]>,
  orderedSlots: OptimizerSlot[],
  validInventory: ConfirmedInventoryBatch[],
  meta: BuildMeta,
): OptimizedPlan {
  const slotDecisions: SlotDecision[] = []
  const confirmationAlternatives: SlotDecision[] = []
  let totalPurchase = BigInt('0')
  const consumedByBatch = new Map<string, bigint>()

  // Every choice in the primary plan is feasible (fully priced, within budget).
  best.chosen.forEach((choice, i) => {
    const slot = orderedSlots[i]
    const slotRejections = rejectionsBySlot.get(idKey(slot.slotId)) ?? []
    if (choice === null) {
      slotDecisions.push({
        slotId: slot.slotId,
        date: slot.date,
        chosenRecipeId: null,
        rejectedRecipes: slotRejections,
        allocationLines: [],
        shortfalls: [],
        purchaseDollarsString: '0.00',
        hasUnpricedPurchase: false,
        urgencyUtil: 0,
        explanation: 'slot left unfilled in the feasible primary plan',
      })
      // Surface a flagged alternative for this slot, if one exists, separately.
      const flagged = confirmationBySlot.get(idKey(slot.slotId))
      if (flagged !== undefined) {
        confirmationAlternatives.push({
          slotId: slot.slotId,
          date: slot.date,
          chosenRecipeId: flagged.recipeId,
          rejectedRecipes: [],
          allocationLines: flagged.lines,
          shortfalls: flagged.shortfalls,
          purchaseDollarsString: flagged.purchaseCents === null ? null : centsToString(flagged.purchaseCents),
          hasUnpricedPurchase: flagged.hasUnpricedPurchase,
          urgencyUtil: flagged.urgencyUtil,
          explanation: flagged.hasUnpricedPurchase
            ? 'alternative fills this slot but requires an unpriced purchase; needs user confirmation and is not part of the feasible plan'
            : 'alternative fills this slot but exceeds the budget; needs user confirmation and is not part of the feasible plan',
        })
      }
      return
    }
    for (const [k, v] of choice.balancesDelta) consumedByBatch.set(k, (consumedByBatch.get(k) ?? BigInt('0')) + v)
    if (choice.purchaseCents !== null) totalPurchase += choice.purchaseCents
    slotDecisions.push({
      slotId: slot.slotId,
      date: slot.date,
      chosenRecipeId: choice.recipeId,
      rejectedRecipes: slotRejections.filter((r) => idKey(r.recipeId) !== idKey(choice.recipeId)),
      allocationLines: choice.lines,
      shortfalls: choice.shortfalls,
      purchaseDollarsString: centsToString(choice.purchaseCents ?? BigInt('0')),
      hasUnpricedPurchase: false,
      urgencyUtil: choice.urgencyUtil,
      explanation: `selected; urgency utilization ${choice.urgencyUtil}, purchase ${centsToString(choice.purchaseCents ?? BigInt('0'))}`,
    })
  })

  const withinBudget = totalPurchase <= budgetCents
  const feasible = withinBudget
  const requiresConfirmation = confirmationAlternatives.length > 0

  // Projected savings: priced value of inventory consumed (what buying it would
  // have cost). Honest incompleteness: null when any consumed batch is unpriced,
  // so the figure never understates by treating unknown prices as zero.
  let savings: bigint | null = BigInt('0')
  const priceIndex = buildPriceIndex(input.priceBook)
  let batchesFullyConsumed = 0
  for (const [key, consumed] of consumedByBatch) {
    const original = batchOriginalMilli.get(key)
    if (original !== undefined && consumed >= original && original > BigInt('0')) batchesFullyConsumed += 1
    const batch = validInventory.find((b) => idKey(b.itemId) === key)
    if (batch === undefined) continue
    const priced = priceShortage(priceIndex, batch.ingredientName ? resolveKey(batch.ingredientName) : '', Number(consumed) / 1000, batch.unit as string)
    if (priced === null) savings = null
    else if (savings !== null) savings += priced
  }

  const warnings = [...meta.warnings]
  if (requiresConfirmation) {
    warnings.push(
      'some slots can only be filled by unpriced or over-budget purchases; those are returned as confirmation alternatives, not in the feasible plan',
    )
  }
  const filledCount = slotDecisions.filter((d) => d.chosenRecipeId !== null).length

  return {
    feasible,
    requiresConfirmation,
    slotDecisions,
    totalPurchaseDollarsString: centsToString(totalPurchase),
    budgetDollarsString: centsToString(budgetCents),
    withinBudget,
    projectedUrgencyUtil: Math.round(best.urgency * 1000) / 1000,
    projectedSavingsDollarsString: savings === null ? null : centsToString(savings),
    projectedSavingsComplete: savings !== null,
    wastePreventedEstimate: {
      batchesFullyConsumed,
      note: 'estimate only; measured waste prevention comes from consumption_events, not this projection',
    },
    balances: buildBalances(validInventory, consumedByBatch),
    optimalWithinBounds: meta.optimalWithinBounds,
    stabilityApplied: meta.stabilityApplied,
    searchExhausted: meta.searchExhausted,
    nodesEvaluated: meta.nodesEvaluated,
    confirmationAlternatives,
    warnings,
    explanation:
      `feasible plan: ${filledCount} slot(s) filled within budget` +
      (requiresConfirmation
        ? `; ${confirmationAlternatives.length} slot(s) have confirmation-required alternatives (unpriced or over-budget)`
        : ''),
  }
}

function resolveKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase().replace(/[.,;!:]+$/, '')
}

function buildBalances(validInventory: ConfirmedInventoryBatch[], consumed: Map<string, bigint>): SimulatedBalance[] {
  const balances: SimulatedBalance[] = []
  for (const b of validInventory) {
    const key = idKey(b.itemId)
    const original = BigInt(Math.round(b.quantity * 1000))
    const used = consumed.get(key) ?? BigInt('0')
    balances.push({
      itemId: b.itemId,
      ingredientKey: resolveKey(b.ingredientName),
      originalQuantity: Number(original) / 1000,
      unit: b.unit as SimulatedBalance['unit'],
      allocatedTotal: Number(used) / 1000,
      remainingQuantity: Number(original - used) / 1000,
    })
  }
  balances.sort((a, b) =>
    a.ingredientKey === b.ingredientKey
      ? idKey(a.itemId) < idKey(b.itemId) ? -1 : 1
      : a.ingredientKey < b.ingredientKey ? -1 : 1,
  )
  return balances
}
