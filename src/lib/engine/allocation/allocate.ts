import { resolveIngredientKey } from './names.ts'
import {
  ceilMilli,
  cmp,
  floorMilli,
  isPositive,
  isZero,
  milliFromNumber,
  milliToNumber,
  min,
  mul,
  rat,
  ratFromMilli,
  ratToFractionString,
  sub,
  type Rat,
} from './rational.ts'
import type {
  AllocationLine,
  AllocationResult,
  AllocationShortfall,
  InventoryBatch,
  MealSlot,
  Recipe,
  RecipeAllocationStatus,
  RequirementStatus,
  ShortfallReason,
  SimulatedBalance,
  SlotAllocationStatus,
} from './types.ts'
import {
  areCompatible,
  fromFamilyBase,
  isCanonicalUnit,
  toFamilyBase,
  type Unit,
} from './units.ts'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

interface UsableBatch {
  itemId: string
  itemIdRaw: string | number
  ingredientKey: string
  displayName: string
  remainingMilli: bigint
  originalMilli: bigint
  unit: Unit
  urgencyScore: number
  daysLeft: number | null
  residueNote: string | null
}

function idKey(id: string | number): string {
  // Numeric and string IDs unify on their string form so references match
  // deterministically regardless of the caller's ID typing.
  return String(id)
}

function compareIds(a: string | number, b: string | number): number {
  return idKey(a) < idKey(b) ? -1 : idKey(a) > idKey(b) ? 1 : 0
}

function compareNumericIds(a: string, b: string): number {
  const an = Number(a)
  const bn = Number(b)
  if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn
  return a < b ? -1 : a > b ? 1 : 0
}

function isValidStrictDate(value: string): boolean {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const utc = new Date(Date.UTC(y, m - 1, d))
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  )
}

function requirementIdentifier(
  recipeId: string | number,
  requirementId: string | number | undefined,
  index: number,
): string {
  return requirementId === undefined
    ? `${idKey(recipeId)}:ingredient:${index}`
    : `${idKey(recipeId)}:${idKey(requirementId)}`
}

function sortBatches(a: UsableBatch, b: UsableBatch): number {
  if (b.urgencyScore !== a.urgencyScore) return b.urgencyScore - a.urgencyScore
  const ad = a.daysLeft ?? Number.MAX_SAFE_INTEGER
  const bd = b.daysLeft ?? Number.MAX_SAFE_INTEGER
  if (ad !== bd) return ad - bd
  return compareNumericIds(a.itemId, b.itemId)
}

export function allocateIngredients(
  recipes: readonly Recipe[],
  slots: readonly MealSlot[],
  batches: readonly InventoryBatch[],
): AllocationResult {
  const warnings: string[] = []
  const lines: AllocationLine[] = []
  const shortfalls: AllocationShortfall[] = []
  const balances: SimulatedBalance[] = []
  const perSlot: SlotAllocationStatus[] = []
  const perRecipeById = new Map<string, RecipeAllocationStatus>()
  const requirementStatusesBySlot = new Map<string, RequirementStatus[]>()

  // --- Input validation: duplicates, references, dates, servings, quantities, units ---
  const duplicateWarnings: string[] = []
  const seenRecipeIds = new Set<string>()
  for (const recipe of recipes) {
    const key = idKey(recipe.recipeId)
    if (seenRecipeIds.has(key)) duplicateWarnings.push(`duplicate recipeId ${key}`)
    else seenRecipeIds.add(key)
  }
  const seenSlotIds = new Set<string>()
  for (const slot of slots) {
    const key = idKey(slot.slotId)
    if (seenSlotIds.has(key)) duplicateWarnings.push(`duplicate slotId ${key}`)
    else seenSlotIds.add(key)
  }
  const seenBatchIds = new Set<string>()
  for (const batch of batches) {
    const key = idKey(batch.itemId)
    if (seenBatchIds.has(key)) duplicateWarnings.push(`duplicate inventory itemId ${key}`)
    else seenBatchIds.add(key)
  }
  for (const w of duplicateWarnings) warnings.push(`invalid input ignored: ${w}`)

  const recipesById = new Map<string, Recipe>()
  for (const recipe of recipes) recipesById.set(idKey(recipe.recipeId), recipe)

  const slotsByRecipe = new Map<string, MealSlot[]>()
  for (const recipe of recipes) slotsByRecipe.set(idKey(recipe.recipeId), [])
  for (const slot of slots) {
    const key = idKey(slot.recipeId)
    if (!recipesById.has(key)) {
      warnings.push(`slot ${idKey(slot.slotId)} references unknown recipeId ${key}`)
      continue
    }
    ;(slotsByRecipe.get(key) as MealSlot[]).push(slot)
  }

  // --- Build usable batches (eligibility, quantity, unit, urgency validation) ---
  const usableByKey = new Map<string, UsableBatch[]>()
  const originalBatches = new Map<string, InventoryBatch>()
  const originalOrder: string[] = []
  for (const batch of batches) {
    const key = idKey(batch.itemId)
    originalBatches.set(key, batch)
    originalOrder.push(key)
    const milli = milliFromNumber(batch.quantity)
    const unit = isCanonicalUnit(batch.unit) ? (batch.unit as Unit) : null
    const urgency = batch.urgency ?? ({} as InventoryBatch['urgency'])
    const urgencyValid =
      typeof urgency.score === 'number' &&
      Number.isFinite(urgency.score) &&
      urgency.score >= 0 &&
      urgency.score <= 100 &&
      typeof urgency.eligible === 'boolean' &&
      typeof urgency.requiresConfirmation === 'boolean' &&
      typeof urgency.expired === 'boolean'
    const reasons: string[] = []
    if (milli === null || milli <= BigInt('0')) reasons.push('quantity must be a positive number with at most three decimals')
    if (unit === null) reasons.push('unit must be a canonical unit')
    if (!urgencyValid) reasons.push('urgency projection must carry a bounded score and boolean eligibility flags')
    if (urgencyValid && (urgency.expired || urgency.requiresConfirmation || !urgency.eligible)) {
      reasons.push('batch is not eligible for automatic allocation')
    }
    if (typeof batch.ingredientName !== 'string' || batch.ingredientName.trim().length === 0) {
      reasons.push('ingredientName must be a non-empty string')
    }
    if (reasons.length > 0) {
      warnings.push(`inventory batch ${key} excluded: ${reasons.join('; ')}`)
      continue
    }
    const usable: UsableBatch = {
      itemId: key,
      itemIdRaw: batch.itemId,
      ingredientKey: resolveIngredientKey(batch.ingredientName),
      displayName: batch.ingredientName,
      remainingMilli: milli as bigint,
      originalMilli: milli as bigint,
      unit: unit as Unit,
      urgencyScore: (batch.urgency as NonNullable<InventoryBatch['urgency']>).score,
      daysLeft:
        typeof (batch.urgency as NonNullable<InventoryBatch['urgency']>).daysLeft === 'number'
          ? ((batch.urgency as NonNullable<InventoryBatch['urgency']>).daysLeft as number)
          : null,
      residueNote: null,
    }
    const list = usableByKey.get(usable.ingredientKey) ?? []
    list.push(usable)
    usableByKey.set(usable.ingredientKey, list)
  }
  for (const list of usableByKey.values()) list.sort(sortBatches)

  const consumedMilli = new Map<string, bigint>()
  for (const key of originalOrder) consumedMilli.set(key, BigInt('0'))

  // --- Deterministic slot order: date, then slotId, then recipeId ---
  const orderedSlots = [...slots].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    const s = compareNumericIds(idKey(a.slotId), idKey(b.slotId))
    if (s !== 0) return s
    return compareIds(a.recipeId, b.recipeId)
  })

  // Each allocateIngredients call is fully independent: all state above is local,
  // inputs are never mutated, and simulated balances never touch the database.
  // The future optimizer evaluates each candidate by calling this pure function
  // with that candidate's own slot list; partial fulfillment of one candidate
  // cannot contaminate another candidate's evaluation, and "rollback" is simply
  // discarding the returned simulation.

  for (const slot of orderedSlots) {
    const slotKey = idKey(slot.slotId)
    const recipeKey = idKey(slot.recipeId)
    const recipe = recipesById.get(recipeKey)
    const statuses: RequirementStatus[] = []
    requirementStatusesBySlot.set(slotKey, statuses)
    let slotValid = true

    if (!isValidStrictDate(slot.date)) {
      warnings.push(`slot ${slotKey} has invalid date; slot treated as invalid`)
      slotValid = false
    }
    if (recipe === undefined) {
      slotValid = false
    }
    let servingsRat: Rat | null = rat(BigInt('1'))
    const servings = slot.servings ?? 1
    const servingsMilli = milliFromNumber(servings)
    if (
      typeof servings !== 'number' ||
      !Number.isFinite(servings) ||
      servings <= 0 ||
      servingsMilli === null ||
      servingsMilli <= BigInt('0')
    ) {
      warnings.push(`slot ${slotKey} has invalid servings multiplier; slot treated as invalid`)
      slotValid = false
      servingsRat = null
    } else {
      servingsRat = ratFromMilli(servingsMilli)
    }

    if (recipe !== undefined) {
      recipe.ingredients.forEach((requirement, index) => {
        const requirementId = requirementIdentifier(
          recipe.recipeId,
          requirement.requirementId,
          index,
        )
        const displayName =
          typeof requirement.name === 'string' && requirement.name.trim().length > 0
            ? requirement.name
            : ''
        const ingredientKey = displayName === '' ? '' : resolveIngredientKey(requirement.name)
        const milli = milliFromNumber(requirement.quantity)
        const unit = isCanonicalUnit(requirement.unit) ? (requirement.unit as Unit) : null
        const invalidReasons: string[] = []
        if (displayName === '') invalidReasons.push('name must be a non-empty string')
        if (milli === null || milli <= BigInt('0')) {
          invalidReasons.push('quantity must be a positive number with at most three decimals')
        }
        if (unit === null) invalidReasons.push('unit must be a canonical unit')

        const pushStatus = (
          satisfied: number,
          fully: boolean,
          residual: Rat,
          reason?: ShortfallReason,
        ) => {
          statuses.push({
            requirementId,
            ingredientKey,
            displayName,
            requiredQuantity: milli === null || milli <= BigInt('0') ? 0 : milliToNumber(milli),
            requirementUnit: String(requirement.unit),
            satisfiedQuantity: satisfied,
            fullySatisfied: fully,
            exactResidual: ratToFractionString(residual),
            ...(reason === undefined ? {} : { shortfallReason: reason }),
          })
        }

        if (invalidReasons.length > 0 || servingsRat === null) {
          const reason: ShortfallReason = 'invalidRequirement'
          shortfalls.push({
            slotId: slot.slotId,
            recipeId: slot.recipeId,
            requirementId,
            ingredientKey,
            displayName,
            requiredQuantity: milli === null || milli <= BigInt('0') ? 0 : milliToNumber(milli),
            requirementUnit: String(requirement.unit),
            missingQuantity: milli === null || milli <= BigInt('0') ? 0 : milliToNumber(milli),
            exactResidual: '0/1',
            reason,
            matchedBatchItemIds: [],
            explanation: `requirement rejected: ${invalidReasons.join('; ') || 'invalid slot'}`,
          })
          pushStatus(0, false, rat(BigInt('1')), reason)
          return
        }

        const usableUnit = unit as Unit
        const needPerServing = ratFromMilli(milli as bigint)
        const needInUnits = mul(needPerServing, servingsRat as Rat)
        const needBase = toFamilyBase(needInUnits, usableUnit)
        const candidates = usableByKey.get(ingredientKey) ?? []
        const matched: Array<string | number> = []
        const compatibleCandidates = candidates.filter((c) =>
          areCompatible(c.unit, usableUnit),
        )
        let residual = needBase
        let allocatedLinesForRequirement = 0
        for (const candidate of compatibleCandidates) {
          if (isZero(residual) || !isPositive(residual)) break
          const availableUnits = ratFromMilli(candidate.remainingMilli)
          const availableBase = toFamilyBase(availableUnits, candidate.unit)
          const allocationBase = min(residual, availableBase)
          if (!isPositive(allocationBase)) continue
          matched.push(candidate.itemIdRaw)
          const allocationInBatchUnit = fromFamilyBase(allocationBase, candidate.unit)
          const emittedMilli = floorMilli(allocationInBatchUnit)
          if (emittedMilli <= BigInt('0')) continue
          // Deduct exactly what is emitted, in the batch's canonical unit.
          candidate.remainingMilli = candidate.remainingMilli - emittedMilli
          consumedMilli.set(candidate.itemId, (consumedMilli.get(candidate.itemId) as bigint) + emittedMilli)
          const consumedUnits = ratFromMilli(emittedMilli)
          const consumedBase = toFamilyBase(consumedUnits, candidate.unit)
          residual = sub(residual, consumedBase)
          allocatedLinesForRequirement += 1
          const allocatedNumber = milliToNumber(emittedMilli)
          lines.push({
            slotId: slot.slotId,
            recipeId: slot.recipeId,
            requirementId,
            ingredientKey,
            displayName,
            batchItemId: candidate.itemIdRaw,
            allocatedQuantity: allocatedNumber,
            batchUnit: candidate.unit,
            urgencyScoreAtAllocation: candidate.urgencyScore,
            explanation:
              `allocated ${allocatedNumber} ${candidate.unit} of ${candidate.displayName} ` +
              `(batch ${candidate.itemId}, urgency ${candidate.urgencyScore})` +
              (cmp(allocationInBatchUnit, consumedUnits) !== 0
                ? `; sub-milli remainder ${ratToFractionString(sub(allocationInBatchUnit, consumedUnits))} left available`
                : ''),
          })
          if (cmp(allocationInBatchUnit, consumedUnits) !== 0) {
            candidate.residueNote =
              candidate.residueNote ??
              `allocation floored below the exact planned amount; unconsumed residue remains available`
          }
        }
        const emittedBaseTotal = sub(needBase, residual)
        const satisfiedInRequirementUnit = fromFamilyBase(emittedBaseTotal, usableUnit)
        const satisfiedMilli = floorMilli(satisfiedInRequirementUnit)
        const fully = isZero(residual)
        if (!fully) {
          const missingMilli = ceilMilli(fromFamilyBase(residual, usableUnit))
          const reason: ShortfallReason =
            compatibleCandidates.length === 0
              ? candidates.length > 0
                ? 'incompatibleUnits'
                : 'noInventoryNamed'
              : 'insufficientQuantity'
          shortfalls.push({
            slotId: slot.slotId,
            recipeId: slot.recipeId,
            requirementId,
            ingredientKey,
            displayName,
            requiredQuantity: milliToNumber(milli as bigint),
            requirementUnit: usableUnit,
            missingQuantity: milliToNumber(missingMilli),
            exactResidual: ratToFractionString(residual),
            reason,
            matchedBatchItemIds: matched,
            explanation:
              reason === 'noInventoryNamed'
                ? `no eligible inventory batch matched ingredient key ${ingredientKey}`
                : reason === 'incompatibleUnits'
                  ? `inventory exists for ${ingredientKey} but in incompatible unit families`
                  : `eligible stock exhausted; exact residual demand ${ratToFractionString(residual)} in family base units`,
          })
        }
        pushStatus(
          satisfiedMilli <= BigInt('0') ? 0 : milliToNumber(satisfiedMilli),
          fully,
          residual,
          fully ? undefined : (shortfalls[shortfalls.length - 1] as AllocationShortfall).reason,
        )
        void allocatedLinesForRequirement
      })
    }

    const slotShortfalls = shortfalls.filter((s) => idKey(s.slotId) === slotKey)
    const slotLines = lines.filter((l) => idKey(l.slotId) === slotKey)
    perSlot.push({
      slotId: slot.slotId,
      recipeId: slot.recipeId,
      date: slot.date,
      valid: slotValid,
      fullySatisfied: slotValid && statuses.length > 0 && statuses.every((s) => s.fullySatisfied),
      lineCount: slotLines.length,
      shortfallCount: slotShortfalls.length,
      requirements: statuses,
    })
  }

  for (const key of originalOrder) {
    const batch = originalBatches.get(key) as InventoryBatch
    const usableLists = usableByKey.get(resolveIngredientKey(batch.ingredientName)) ?? []
    const usable = usableLists.find((u) => u.itemId === key) ?? null
    const unit = isCanonicalUnit(batch.unit) ? (batch.unit as Unit) : ('piece' as Unit)
    const original = milliFromNumber(batch.quantity) ?? BigInt('0')
    const consumed = consumedMilli.get(key) as bigint
    balances.push({
      itemId: batch.itemId,
      ingredientKey: resolveIngredientKey(batch.ingredientName),
      originalQuantity: milliToNumber(original),
      unit,
      allocatedTotal: milliToNumber(consumed),
      remainingQuantity: milliToNumber(original - consumed),
      ...(usable?.residueNote ? { remainderNote: usable.residueNote } : {}),
    })
  }
  balances.sort((a, b) =>
    a.ingredientKey === b.ingredientKey
      ? compareNumericIds(idKey(a.itemId), idKey(b.itemId))
      : a.ingredientKey < b.ingredientKey
        ? -1
        : 1,
  )

  perSlot.sort((a, b) =>
    a.date === b.date
      ? compareNumericIds(idKey(a.slotId), idKey(b.slotId))
      : a.date < b.date
        ? -1
        : 1,
  )

  for (const recipe of recipes) {
    const key = idKey(recipe.recipeId)
    const recipeSlots = slotsByRecipe.get(key) as MealSlot[]
    const slotKeys = new Set(recipeSlots.map((s) => idKey(s.slotId)))
    const recipeLines = lines.filter((l) => slotKeys.has(idKey(l.slotId)))
    const recipeShortfalls = shortfalls.filter((s) => slotKeys.has(idKey(s.slotId)))
    perRecipeById.set(key, {
      recipeId: recipe.recipeId,
      slotIds: recipeSlots.map((s) => s.slotId),
      fullySatisfied:
        recipeSlots.length > 0 &&
        recipeShortfalls.length === 0 &&
        recipeSlots.every((s) => {
          const st = perSlot.find((p) => idKey(p.slotId) === idKey(s.slotId))
          return st !== undefined && st.valid && st.fullySatisfied
        }),
      shortfallCount: recipeShortfalls.length,
      totalAllocatedLines: recipeLines.length,
    })
  }
  const perRecipe = [...recipes]
    .map((r) => perRecipeById.get(idKey(r.recipeId)) as RecipeAllocationStatus)
    .sort((a, b) => compareNumericIds(idKey(a.recipeId), idKey(b.recipeId)))

  return { lines, shortfalls, balances, perSlot, perRecipe, warnings }
}
