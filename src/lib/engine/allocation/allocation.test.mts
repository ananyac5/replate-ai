import assert from 'node:assert/strict'
import { deepStrictEqual, notStrictEqual } from 'node:assert'
import { describe, it } from 'node:test'
import {
  allocateIngredients,
  normalizeIngredientName,
  resolveIngredientKey,
} from './index.ts'
import type {
  AllocationResult,
  InventoryBatch,
  MealSlot,
  Recipe,
  UrgencyProjection,
} from './index.ts'

function urgency(overrides: Partial<UrgencyProjection> = {}): UrgencyProjection {
  return {
    score: 50,
    eligible: true,
    requiresConfirmation: false,
    expired: false,
    daysLeft: 3,
    ...overrides,
  }
}

function batch(overrides: Partial<InventoryBatch> = {}): InventoryBatch {
  return {
    itemId: 1,
    ingredientName: 'rice',
    quantity: 1,
    unit: 'kg',
    urgency: urgency(),
    ...overrides,
  }
}

function recipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    recipeId: 10,
    title: 'Rice bowl',
    ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }],
    ...overrides,
  }
}

function slot(overrides: Partial<MealSlot> = {}): MealSlot {
  return {
    slotId: 100,
    date: '2027-01-05',
    recipeId: 10,
    servings: 1,
    ...overrides,
  }
}

function reasons(result: AllocationResult, reason: string): number {
  return result.shortfalls.filter((s) => s.reason === reason).length
}

describe('name normalization and conservative matching', () => {
  it('normalizes case, spacing, and punctuation', () => {
    assert.equal(resolveIngredientKey('  Eggs '), 'egg')
    assert.equal(resolveIngredientKey('EGGS.'), 'egg')
    assert.equal(normalizeIngredientName('  Extra   Space '), 'extra space')
  })

  it('bridges only curated aliases in both directions', () => {
    assert.equal(resolveIngredientKey('aubergine'), 'eggplant')
    assert.equal(resolveIngredientKey('Eggplant'), 'eggplant')
  })

  it('never matches an unsafe substitution', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [{ name: 'chili flakes', quantity: 1, unit: 'tsp' }] })],
      [slot()],
      [batch({ ingredientName: 'chili powder', quantity: 5, unit: 'tsp' })],
    )
    assert.equal(reasons(result, 'noInventoryNamed'), 1)
    assert.equal(result.lines.length, 0)
  })

  it('matches an aliased requirement to its inventory key', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [{ name: 'aubergine', quantity: 300, unit: 'g' }] })],
      [slot()],
      [batch({ ingredientName: 'Eggplant', quantity: 500, unit: 'g' })],
    )
    assert.equal(result.lines.length, 1)
    assert.equal(result.lines[0].allocatedQuantity, 300)
  })
})

describe('unit conversion and incompatibility', () => {
  it('converts kg requirements onto gram batches exactly', () => {
    const result = allocateIngredients(
      [recipe()],
      [slot()],
      [batch({ quantity: 800, unit: 'g' })],
    )
    assert.equal(result.lines.length, 1)
    assert.equal(result.lines[0].batchUnit, 'g')
    assert.equal(result.lines[0].allocatedQuantity, 500)
    assert.equal(result.balances[0].remainingQuantity, 300)
  })

  it('converts spoon-and-cup household measures exactly', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [{ name: 'oil', quantity: 0.25, unit: 'cup' }] })],
      [slot()],
      [batch({ ingredientName: 'oil', quantity: 100, unit: 'tsp' })],
    )
    assert.equal(result.lines[0].allocatedQuantity, 12)
    assert.equal(result.balances[0].remainingQuantity, 88)
  })

  it('rejects incompatible unit families without guessing density', () => {
    const gramsOnly = allocateIngredients(
      [recipe({ ingredients: [{ name: 'flour', quantity: 2, unit: 'cup' }] })],
      [slot()],
      [batch({ ingredientName: 'flour', quantity: 500, unit: 'g' })],
    )
    assert.equal(reasons(gramsOnly, 'incompatibleUnits'), 1)
    assert.equal(gramsOnly.lines.length, 0)

    const pieceVsKg = allocateIngredients(
      [recipe({ ingredients: [{ name: 'apple', quantity: 2, unit: 'piece' }] })],
      [slot()],
      [batch({ ingredientName: 'apple', quantity: 2, unit: 'kg' })],
    )
    assert.equal(reasons(pieceVsKg, 'incompatibleUnits'), 1)
  })

  it('treats every count unit as its own singleton family', () => {
    const same = allocateIngredients(
      [recipe({ ingredients: [{ name: 'egg', quantity: 2, unit: 'piece' }] })],
      [slot()],
      [batch({ ingredientName: 'egg', quantity: 6, unit: 'piece' })],
    )
    assert.equal(same.lines[0].allocatedQuantity, 2)

    const cross = allocateIngredients(
      [recipe({ ingredients: [{ name: 'bread', quantity: 2, unit: 'slice' }] })],
      [slot()],
      [batch({ ingredientName: 'bread', quantity: 6, unit: 'piece' })],
    )
    assert.equal(reasons(cross, 'incompatibleUnits'), 1)
  })
})

describe('sub-milli residuals and conservative shortage display', () => {
  it('does not mark a rounded-to-zero residual as satisfied and rounds shortages up', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [{ name: 'butter', quantity: 1, unit: 'oz' }] })],
      [slot()],
      [batch({ ingredientName: 'butter', quantity: 28.349, unit: 'g' })],
    )
    const status = result.perSlot[0].requirements[0]
    assert.equal(status.fullySatisfied, false)
    assert.equal(status.satisfiedQuantity, 0.999)
    assert.notEqual(status.exactResidual, '0/1')
    const shortfall = result.shortfalls[0]
    assert.equal(shortfall.reason, 'insufficientQuantity')
    assert.equal(shortfall.missingQuantity, 0.001)
    assert.equal(result.balances[0].remainingQuantity, 0)
  })
})

describe('prioritization, batches, and conservation', () => {
  it('allocates across multiple batches of the same ingredient in urgency order', () => {
    const result = allocateIngredients(
      [recipe()],
      [slot()],
      [
        batch({ itemId: 2, quantity: 300, unit: 'g', urgency: urgency({ score: 40 }) }),
        batch({ itemId: 1, quantity: 400, unit: 'g', urgency: urgency({ score: 90 }) }),
      ],
    )
    assert.deepEqual(
      result.lines.map((l) => [l.batchItemId, l.allocatedQuantity]),
      [[1, 400], [2, 100]],
    )
    assert.equal(result.balances.find((b) => b.itemId === 1)?.remainingQuantity, 0)
    assert.equal(result.balances.find((b) => b.itemId === 2)?.remainingQuantity, 200)
  })

  it('breaks equal-score ties by earlier expiry then itemId, independent of input order', () => {
    const batches = [
      batch({ itemId: 7, quantity: 200, unit: 'g', urgency: urgency({ score: 70, daysLeft: 5 }) }),
      batch({ itemId: 3, quantity: 200, unit: 'g', urgency: urgency({ score: 70, daysLeft: 1 }) }),
      batch({ itemId: 9, quantity: 200, unit: 'g', urgency: urgency({ score: 90, daysLeft: 9 }) }),
    ]
    const forward = allocateIngredients([recipe()], [slot()], batches)
    const reversed = allocateIngredients([recipe()], [slot()], [...batches].reverse())
    deepStrictEqual(forward, reversed)
    assert.deepEqual(forward.lines.map((l) => l.batchItemId), [9, 3, 7])
  })

  it('excludes expired, invalid, depleted, and confirmation-required batches', () => {
    const result = allocateIngredients(
      [recipe()],
      [slot()],
      [
        batch({ itemId: 1, quantity: 1, unit: 'kg', urgency: urgency({ expired: true, eligible: false }) }),
        batch({ itemId: 2, quantity: 1, unit: 'kg', urgency: urgency({ requiresConfirmation: true, eligible: false }) }),
        batch({ itemId: 3, quantity: 0, unit: 'kg' }),
        batch({ itemId: 4, quantity: -2, unit: 'kg' }),
        batch({ itemId: 5, quantity: 1, unit: 'kg', urgency: { score: 999, eligible: true, requiresConfirmation: false, expired: false } }),
      ],
    )
    assert.equal(result.lines.length, 0)
    assert.equal(reasons(result, 'noInventoryNamed'), 1)
    assert.equal(result.warnings.filter((w) => w.includes('excluded')).length, 5)
  })

  it('prevents double allocation across recipes and meal slots', () => {
    const recipes = [
      recipe({ recipeId: 10, ingredients: [{ name: 'milk', quantity: 0.6, unit: 'l' }] }),
      recipe({ recipeId: 11, title: 'Second', ingredients: [{ name: 'milk', quantity: 0.5, unit: 'l' }] }),
    ]
    const result = allocateIngredients(
      recipes,
      [
        slot({ slotId: 1, date: '2027-01-05', recipeId: 10 }),
        slot({ slotId: 2, date: '2027-01-06', recipeId: 11 }),
        slot({ slotId: 3, date: '2027-01-07', recipeId: 10 }),
      ],
      [batch({ ingredientName: 'milk', quantity: 1, unit: 'l' })],
    )
    assert.deepEqual(
      result.lines.map((l) => [l.slotId, l.allocatedQuantity]),
      [[1, 0.6], [2, 0.4]],
    )
    assert.equal(result.balances[0].remainingQuantity, 0)
    assert.equal(reasons(result, 'insufficientQuantity'), 2)
    assert.deepEqual(result.shortfalls.map((x) => x.slotId), [2, 3])
    assert.deepEqual(result.shortfalls.map((x) => x.missingQuantity), [0.1, 0.6])
  })

  it('scales requirements by servings exactly', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [{ name: 'rice', quantity: 0.25, unit: 'kg' }] })],
      [slot({ servings: 2 })],
      [batch({ quantity: 1, unit: 'kg' })],
    )
    assert.equal(result.lines[0].allocatedQuantity, 0.5)
    assert.equal(result.balances[0].remainingQuantity, 0.5)
  })

  it('conserves inventory exactly across a grid of fractional allocations', () => {
    const batches = [
      batch({ itemId: 1, ingredientName: 'flour', quantity: 1.137, unit: 'kg' }),
      batch({ itemId: 2, ingredientName: 'sugar', quantity: 0.999, unit: 'g' }),
      batch({ itemId: 3, ingredientName: 'oil', quantity: 7.777, unit: 'tsp' }),
      batch({ itemId: 4, ingredientName: 'beans', quantity: 3, unit: 'piece' }),
    ]
    const recipes = [
      recipe({ recipeId: 1, ingredients: [
        { name: 'flour', quantity: 0.333, unit: 'kg' },
        { name: 'sugar', quantity: 0.5, unit: 'g' },
      ] }),
      recipe({ recipeId: 2, ingredients: [
        { name: 'oil', quantity: 0.125, unit: 'cup' },
        { name: 'beans', quantity: 2, unit: 'piece' },
      ] }),
    ]
    const slots = [
      slot({ slotId: 1, recipeId: 1, servings: 2 }),
      slot({ slotId: 2, recipeId: 2, servings: 1 }),
      slot({ slotId: 3, recipeId: 1, servings: 1 }),
    ]
    const result = allocateIngredients(recipes, slots, batches)
    for (const balance of result.balances) {
      assert.equal(
        balance.allocatedTotal + balance.remainingQuantity,
        balance.originalQuantity,
      )
      const emittedForBatch = result.lines
        .filter((l) => String(l.batchItemId) === String(balance.itemId))
        .reduce((sum, l) => sum + l.allocatedQuantity, 0)
      assert.equal(Math.round((emittedForBatch - balance.allocatedTotal) * 1000), 0)
    }
    for (const line of result.lines) {
      const fraction = String(line.allocatedQuantity).split('.')[1]
      assert.ok(fraction === undefined || fraction.length <= 3)
    }
  })
})

describe('statuses, validation, malformed input, and duplicates', () => {
  it('reports per-slot statuses with requirement identifiers', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [{ requirementId: 'r1', name: 'rice', quantity: 0.5, unit: 'kg' }] })],
      [slot()],
      [batch({ quantity: 1, unit: 'kg' })],
    )
    assert.equal(result.perSlot.length, 1)
    const requirement = result.perSlot[0].requirements[0]
    assert.equal(requirement.requirementId, '10:r1')
    assert.equal(requirement.fullySatisfied, true)
    assert.equal(requirement.exactResidual, '0/1')
    assert.equal(result.perSlot[0].fullySatisfied, true)
    assert.equal(result.lines[0].requirementId, '10:r1')
  })

  it('distinguishes missing ingredients from quantity shortfalls', () => {
    const missing = allocateIngredients(
      [recipe({ ingredients: [{ name: 'saffron', quantity: 1, unit: 'tsp' }] })],
      [slot()],
      [batch()],
    )
    assert.equal(reasons(missing, 'noInventoryNamed'), 1)
    assert.equal(missing.shortfalls[0].matchedBatchItemIds.length, 0)

    const thin = allocateIngredients(
      [recipe()],
      [slot()],
      [batch({ quantity: 0.2, unit: 'kg' })],
    )
    assert.equal(reasons(thin, 'insufficientQuantity'), 1)
    assert.equal(thin.shortfalls[0].matchedBatchItemIds.length, 1)
    assert.equal(thin.shortfalls[0].missingQuantity, 0.3)
  })

  it('rejects invalid requirements without throwing', () => {
    const result = allocateIngredients(
      [recipe({ ingredients: [
        { name: '', quantity: 1, unit: 'kg' },
        { name: 'rice', quantity: 0, unit: 'kg' },
        { name: 'rice', quantity: -1, unit: 'kg' },
        { name: 'rice', quantity: Number.NaN, unit: 'kg' },
        { name: 'rice', quantity: 1.2345, unit: 'kg' },
        { name: 'rice', quantity: 1, unit: 'handful' },
      ] })],
      [slot()],
      [batch()],
    )
    assert.equal(reasons(result, 'invalidRequirement'), 6)
    assert.equal(result.lines.length, 0)
    assert.equal(result.perSlot[0].fullySatisfied, false)
  })

  it('marks slots with malformed dates, servings, or unknown recipes invalid', () => {
    const result = allocateIngredients(
      [recipe()],
      [
        slot({ slotId: 1, date: '2027-02-30' }),
        slot({ slotId: 2, servings: 0 }),
        slot({ slotId: 3, recipeId: 999 }),
      ],
      [batch()],
    )
    assert.equal(result.perSlot.filter((s) => s.valid === false).length, 3)
    assert.equal(result.warnings.filter((w) => w.includes('invalid date')).length, 1)
    assert.equal(result.warnings.filter((w) => w.includes('invalid servings')).length, 1)
    assert.equal(result.warnings.filter((w) => w.includes('unknown recipeId')).length, 1)
  })

  it('warns on duplicate recipe, slot, and inventory IDs deterministically', () => {
    const inputs = () => ({
      recipes: [recipe({ recipeId: 5 }), recipe({ recipeId: 5, title: 'Dup' })],
      slots: [slot({ slotId: 1 }), slot({ slotId: 1 })],
      batches: [batch({ itemId: 2 }), batch({ itemId: 2 })],
    })
    const first = allocateIngredients(inputs().recipes, inputs().slots, inputs().batches)
    const second = allocateIngredients(inputs().recipes, inputs().slots, inputs().batches)
    deepStrictEqual(first, second)
    assert.equal(first.warnings.filter((w) => w.includes('duplicate recipeId')).length, 1)
    assert.equal(first.warnings.filter((w) => w.includes('duplicate slotId')).length, 1)
    assert.equal(first.warnings.filter((w) => w.includes('duplicate inventory itemId')).length, 1)
  })

  it('supports multiple slots referencing the same recipe', () => {
    const result = allocateIngredients(
      [recipe()],
      [
        slot({ slotId: 1, date: '2027-01-05' }),
        slot({ slotId: 2, date: '2027-01-06' }),
      ],
      [batch({ quantity: 1.2, unit: 'kg' })],
    )
    assert.deepEqual(result.lines.map((l) => l.allocatedQuantity), [0.5, 0.5])
    assert.equal(result.perRecipe[0].slotIds.length, 2)
    assert.equal(result.perRecipe[0].fullySatisfied, true)
    assert.equal(result.perRecipe[0].totalAllocatedLines, 2)
  })
})

describe('immutability, serialization, and candidate independence', () => {
  it('never mutates its inputs', () => {
    const recipes = [recipe()]
    const slots = [slot()]
    const batches = [batch({ quantity: 0.9, unit: 'kg' })]
    const recipesSnapshot = structuredClone(recipes)
    const slotsSnapshot = structuredClone(slots)
    const batchesSnapshot = structuredClone(batches)
    allocateIngredients(recipes, slots, batches)
    deepStrictEqual(recipes, recipesSnapshot)
    deepStrictEqual(slots, slotsSnapshot)
    deepStrictEqual(batches, batchesSnapshot)
  })

  it('returns JSON-serializable results', () => {
    const result = allocateIngredients(
      [recipe()],
      [slot()],
      [batch({ quantity: 0.75, unit: 'kg' })],
    )
    const round = JSON.parse(JSON.stringify(result))
    deepStrictEqual(round, result)
  })

  it('evaluates candidates independently across separate calls', () => {
    const recipes = [
      recipe({ recipeId: 10, ingredients: [{ name: 'rice', quantity: 0.4, unit: 'kg' }] }),
      recipe({ recipeId: 11, ingredients: [{ name: 'rice', quantity: 0.4, unit: 'kg' }] }),
    ]
    const batches = [batch({ quantity: 1, unit: 'kg' })]
    const slotsA = [slot({ slotId: 1, recipeId: 10 })]
    const slotsB = [slot({ slotId: 2, recipeId: 11 })]
    const before = allocateIngredients(recipes, slotsA, batches)
    allocateIngredients(recipes, slotsB, batches)
    const after = allocateIngredients(recipes, slotsA, batches)
    deepStrictEqual(before, after)
    notStrictEqual(before, after)
    const combined = allocateIngredients(recipes, [...slotsA, ...slotsB], batches)
    assert.equal(combined.shortfalls.length, 0)
    assert.equal(combined.balances[0].remainingQuantity, 0.2)
  })

  it('is deterministic across repeated full runs', () => {
    const recipes = [
      recipe(),
      recipe({ recipeId: 11, ingredients: [{ name: 'beans', quantity: 1, unit: 'piece' }] }),
    ]
    const slots = [slot({ slotId: 2, recipeId: 11 }), slot()]
    const batches = [
      batch({ quantity: 1, unit: 'kg' }),
      batch({ itemId: 2, ingredientName: 'beans', quantity: 2, unit: 'piece' }),
    ]
    deepStrictEqual(
      allocateIngredients(recipes, slots, batches),
      allocateIngredients(recipes, slots, batches),
    )
  })
})
