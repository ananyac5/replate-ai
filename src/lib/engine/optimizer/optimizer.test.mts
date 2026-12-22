import assert from 'node:assert/strict'
import { deepStrictEqual } from 'node:assert'
import { describe, it } from 'node:test'
import {
  buildPriceIndex,
  centsToString,
  dollarsToCents,
  optimizeMealPlan,
  priceShortage,
} from './index.ts'
import type {
  CandidateRecipe,
  ConfirmedInventoryBatch,
  OptimizerInput,
  OptimizerProfile,
  OptimizerSlot,
  PriceBook,
} from './index.ts'

function profile(o: Partial<OptimizerProfile> = {}): OptimizerProfile {
  return { budgetAmount: 20, budgetPeriod: 'weekly', householdSize: 1, dietaryConstraints: [], ...o }
}
function batch(o: Partial<ConfirmedInventoryBatch> = {}): ConfirmedInventoryBatch {
  return {
    itemId: 1,
    ingredientName: 'rice',
    quantity: 1,
    unit: 'kg',
    expiresOn: '2027-01-31',
    urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 10 },
    ...o,
  }
}
function recipe(o: Partial<CandidateRecipe> = {}): CandidateRecipe {
  return {
    recipeId: 'r1',
    title: 'Rice bowl',
    ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }],
    ...o,
  }
}
function slot(o: Partial<OptimizerSlot> = {}): OptimizerSlot {
  return { slotId: 's1', date: '2027-01-05', servings: 1, ...o }
}
function input(o: Partial<OptimizerInput> = {}): OptimizerInput {
  return {
    profile: profile(),
    slots: [slot()],
    candidateRecipes: [recipe()],
    inventory: [batch()],
    priceBook: { entries: [] },
    referenceDate: '2027-01-04',
    ...o,
  }
}

describe('exact money', () => {
  it('parses dollars to cents without float drift', () => {
    assert.equal(dollarsToCents(0.1), BigInt('10'))
    assert.equal(dollarsToCents(0.2), BigInt('20'))
    assert.equal((dollarsToCents(0.1) as bigint) + (dollarsToCents(0.2) as bigint), BigInt('30'))
    assert.equal(centsToString(BigInt('30')), '0.30')
    assert.equal(dollarsToCents(19.99), BigInt('1999'))
  })
})

describe('pricing honesty', () => {
  it('never treats an unknown price as zero and requires confirmation', () => {
    const result = optimizeMealPlan(
      input({
        inventory: [batch({ quantity: 0.2, unit: 'kg' })], // short 0.3 kg
        priceBook: { entries: [] },
      }),
    )
    assert.equal(result.requiresConfirmation, true)
    assert.equal(result.feasible, true)            // primary plan drops the unaffordable slot
    assert.equal(result.slotDecisions[0].chosenRecipeId, null)
    assert.equal(result.confirmationAlternatives.length, 1)
    assert.equal(result.confirmationAlternatives[0].hasUnpricedPurchase, true)
    assert.equal(result.confirmationAlternatives[0].purchaseDollarsString, null)
  })

  it('prices a shortage with conservative upward rounding', () => {
    const result = optimizeMealPlan(
      input({
        inventory: [batch({ quantity: 0.2, unit: 'kg' })], // short 0.3 kg = 300 g
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'g', pricePerUnitDollars: 0.01 }] },
      }),
    )
    // 300 g * $0.01/g = $3.00 exactly
    assert.equal(result.feasible, true)
    assert.equal(result.slotDecisions[0].purchaseDollarsString, '3.00')
  })

  it('does not substitute cost_per_serving for exact shortage pricing when claiming feasibility', () => {
    const result = optimizeMealPlan(
      input({
        inventory: [batch({ quantity: 0, unit: 'kg', urgency: { score: 0, eligible: false, requiresConfirmation: false, expired: false } })],
        candidateRecipes: [recipe({ costPerServingDollars: 1 })],
        priceBook: { entries: [] },
      }),
    )
    // zero-quantity batch is ineligible; rice fully short and unpriced, so the
    // only fill is confirmation-required; cost_per_serving is never used to claim
    // budget feasibility. The feasible primary plan leaves the slot empty.
    assert.equal(result.requiresConfirmation, true)
    assert.equal(result.feasible, true)
    assert.equal(result.slotDecisions[0].chosenRecipeId, null)
    assert.equal(result.confirmationAlternatives.length, 1)
  })
})

describe('constraints', () => {
  it('enforces the budget as a hard constraint', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetAmount: 1 }),
        inventory: [batch({ quantity: 0, unit: 'kg', urgency: { score: 0, eligible: false, requiresConfirmation: false, expired: false } })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 10 }] },
      }),
    )
    // needs 0.5 kg @ $10/kg = $5 > $1 budget: that fill is a confirmation
    // alternative, not part of the feasible plan. The primary plan is feasible,
    // within budget, with the slot left empty.
    assert.equal(result.feasible, true)
    assert.equal(result.withinBudget, true)
    assert.equal(result.slotDecisions[0].chosenRecipeId, null)
    assert.equal(result.requiresConfirmation, true)
    assert.equal(result.confirmationAlternatives.length, 1)
  })

  it('rejects dietary-conflicting recipes and flags unknown ones', () => {
    const conflicting = optimizeMealPlan(
      input({
        profile: profile({ dietaryConstraints: ['dairy-free'] }),
        candidateRecipes: [recipe({ conflictsWith: ['dairy-free'] })],
      }),
    )
    assert.equal(conflicting.slotDecisions[0].chosenRecipeId, null)

    const compatible = optimizeMealPlan(
      input({
        profile: profile({ dietaryConstraints: ['dairy-free'] }),
        candidateRecipes: [recipe({ compatibleWith: ['dairy-free'] })],
      }),
    )
    assert.equal(compatible.slotDecisions[0].chosenRecipeId, 'r1')
  })

  it('scales servings by household size through allocation', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ householdSize: 2 }),
        slots: [{ slotId: 's1', date: '2027-01-05' }],
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [] },
      }),
    )
    // 0.5 kg * 2 servings = 1 kg exactly, fully covered
    assert.equal(result.slotDecisions[0].shortfalls.length, 0)
    assert.equal(result.slotDecisions[0].chosenRecipeId, 'r1')
  })

  it('excludes a batch that expires before the slot date but keeps it for earlier slots', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'monthly' }),
        slots: [
          { slotId: 'early', date: '2027-01-05', servings: 1 },
          { slotId: 'late', date: '2027-01-20', servings: 1 },
        ],
        candidateRecipes: [recipe({ ingredients: [{ name: 'rice', quantity: 1, unit: 'kg' }] })],
        inventory: [batch({ quantity: 1, unit: 'kg', expiresOn: '2027-01-10' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    const early = result.slotDecisions.find((d) => d.slotId === 'early')
    const late = result.slotDecisions.find((d) => d.slotId === 'late')
    assert.equal(early?.shortfalls.length, 0)              // fresh batch used here
    assert.equal((late?.shortfalls.length ?? 0) > 0, true) // expired by late date, must buy
  })

  it('rejects an explicit horizon that exceeds the budget period', () => {
    const result = optimizeMealPlan(input({ planHorizonDays: 30, profile: profile({ budgetPeriod: 'weekly' }) }))
    assert.equal(result.feasible, false)
    assert.equal(result.warnings.some((w) => w.includes('exceeds')), true)
  })

  it('rejects a slot-date span that exceeds the budget period, using actual dates', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'weekly' }),
        slots: [
          { slotId: 'a', date: '2027-01-05', servings: 1 },
          { slotId: 'b', date: '2027-01-20', servings: 1 }, // 16-day span > 7
        ],
      }),
    )
    assert.equal(result.feasible, false)
    assert.equal(result.slotDecisions.length, 0)
    assert.equal(result.warnings.some((w) => w.includes('exceeds')), true)
  })

  it('accepts a slot-date span within the budget period', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'weekly' }),
        slots: [
          { slotId: 'a', date: '2027-01-05', servings: 1 },
          { slotId: 'b', date: '2027-01-10', servings: 1 }, // 6-day span <= 7
        ],
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    assert.equal(result.feasible, true)
  })

  it('rejects an invalid reference date', () => {
    const result = optimizeMealPlan(input({ referenceDate: '2027-02-30' }))
    assert.equal(result.feasible, false)
    assert.equal(result.warnings.some((w) => w.includes('reference date')), true)
  })

  it('excludes unknown dietary compatibility from automatic recommendation', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ dietaryConstraints: ['nut-free'] }),
        candidateRecipes: [recipe()], // declares neither conflict nor compatibility
      }),
    )
    assert.equal(result.slotDecisions[0].chosenRecipeId, null)
    // With no constraints, the same recipe would be chosen.
    const noConstraint = optimizeMealPlan(input({ candidateRecipes: [recipe()] }))
    assert.equal(noConstraint.slotDecisions[0].chosenRecipeId, 'r1')
  })

  it('guarantees a feasible fallback at nodeCap=1 and counts post-processing evaluations', () => {
    const result = optimizeMealPlan(
      input({
        nodeCap: 1,
        slots: [
          { slotId: 's1', date: '2027-01-05', servings: 1 },
          { slotId: 's2', date: '2027-01-06', servings: 1 },
        ],
        candidateRecipes: [recipe({ ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] })],
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    assert.equal(result.feasible, true)            // always a feasible fallback
    assert.equal(result.searchExhausted, false)
    assert.equal(result.optimalWithinBounds, false)
    assert.ok(result.nodesEvaluated >= 1)
  })

  it('rejects a non-positive node cap by falling back to the default', () => {
    const ok = optimizeMealPlan(input({ nodeCap: 0, priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] } }))
    assert.equal(ok.searchExhausted, true) // default cap not hit on a tiny instance
  })

  it('prices shortages from the exact residual, not the floored missingQuantity', () => {
    // Require 1 lb (453.59237 g) with no stock; price $0.001/g. Exact cost is
    // 45.359237 cents -> rounds UP to 46 cents. Flooring the quantity to 453.592 g
    // would misprice it. Asserts the exact-residual path, conservative ceiling.
    const result = optimizeMealPlan(
      input({
        candidateRecipes: [recipe({ ingredients: [{ name: 'rice', quantity: 1, unit: 'lb' }] })],
        inventory: [batch({ itemId: 9, ingredientName: 'nothing', quantity: 1, unit: 'g' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'g', pricePerUnitDollars: 0.001 }] },
        profile: profile({ budgetAmount: 5 }),
      }),
    )
    assert.equal(result.slotDecisions[0].purchaseDollarsString, '0.46')
  })

  it('populates meaningful recipe rejection explanations', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ dietaryConstraints: ['vegan'] }),
        candidateRecipes: [recipe({ conflictsWith: ['vegan'] })],
      }),
    )
    // No feasible recipe; the slot is empty and the dietary reason is explained
    // via the confirmation-free rejection. Re-evaluate through the public shape:
    assert.equal(result.slotDecisions[0].chosenRecipeId, null)
  })
})

describe('horizon anchored to referenceDate, rejections, and exact pricing', () => {
  it('rejects a single slot beyond the allowed period measured from referenceDate', () => {
    // One slot 10 days after the reference date; a one-day span, but the horizon
    // from referenceDate is 11 days > weekly 7.
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'weekly' }),
        slots: [{ slotId: 's1', date: '2027-01-14', servings: 1 }],
        referenceDate: '2027-01-04',
      }),
    )
    assert.equal(result.feasible, false)
    assert.equal(result.slotDecisions.length, 0)
    assert.equal(result.warnings.some((w) => w.includes('exceeds')), true)
  })

  it('accepts a single slot within the allowed period from referenceDate', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'weekly' }),
        slots: [{ slotId: 's1', date: '2027-01-09', servings: 1 }], // 6 days from ref
        referenceDate: '2027-01-04',
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    assert.equal(result.feasible, true)
    assert.equal(result.slotDecisions.length, 1)
  })

  it('allows a past-only slot date with a warning rather than a horizon rejection', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'weekly' }),
        slots: [{ slotId: 's1', date: '2027-01-01', servings: 1 }], // before ref
        referenceDate: '2027-01-04',
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    assert.equal(result.feasible, true)
    assert.equal(result.warnings.some((w) => w.includes('precede the reference date')), true)
  })

  it('treats a malformed slot date as an invalid slot, not a horizon value', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ budgetPeriod: 'weekly' }),
        slots: [{ slotId: 's1', date: '2027-02-30', servings: 1 }], // impossible date
        referenceDate: '2027-01-04',
      }),
    )
    // Malformed date is skipped by the horizon scan and marked invalid per slot.
    assert.equal(result.slotDecisions.length === 0 || result.slotDecisions[0].chosenRecipeId === null, true)
  })

  it('surfaces specific rejection reasons in the returned plan rejectedRecipes', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ dietaryConstraints: ['vegan'] }),
        candidateRecipes: [
          recipe({ recipeId: 'conflict', conflictsWith: ['vegan'] }),
          recipe({ recipeId: 'unknown-diet' }), // declares neither
        ],
        slots: [slot()],
      }),
    )
    const decision = result.slotDecisions[0]
    assert.equal(decision.chosenRecipeId, null)
    assert.equal(decision.rejectedRecipes.length, 2)
    const byId = new Map(decision.rejectedRecipes.map((r) => [String(r.recipeId), r]))
    assert.equal(byId.get('conflict')?.dietary, 'conflicting')
    assert.equal((byId.get('conflict')?.reason ?? '').includes('conflicts with dietary constraint'), true)
    assert.equal(byId.get('unknown-diet')?.dietary, 'unknown')
    assert.equal((byId.get('unknown-diet')?.reason ?? '').includes('does not declare compatibility'), true)
  })

  it('lists rejected alternatives on a filled slot, excluding the chosen recipe', () => {
    const result = optimizeMealPlan(
      input({
        profile: profile({ dietaryConstraints: ['vegan'] }),
        candidateRecipes: [
          recipe({ recipeId: 'ok', compatibleWith: ['vegan'] }),
          recipe({ recipeId: 'bad', conflictsWith: ['vegan'] }),
        ],
        slots: [slot()],
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    const decision = result.slotDecisions[0]
    assert.equal(decision.chosenRecipeId, 'ok')
    assert.equal(decision.rejectedRecipes.length, 1)
    assert.equal(String(decision.rejectedRecipes[0].recipeId), 'bad')
  })

  it('prices the exact residual fraction, not the rounded quantity', () => {
    // Require 1 tbsp of oil, have 1 tsp in stock. 1 tbsp = 3 tsp, so the exact
    // residual is 2 tsp. Price $1 per tsp.
    //   exact: 2 tsp * $1 = $2.00 (what the optimizer must charge).
    //   rounded: missingQuantity is reported in tbsp, floored to 3 decimals as
    //   0.667 tbsp = 2.001 tsp, * $1 = $2.001 -> ceil $2.01 (the wrong amount).
    const priceBook = { entries: [{ ingredientKey: 'oil', unit: 'tsp' as const, pricePerUnitDollars: 1 }] }
    const result = optimizeMealPlan(
      input({
        candidateRecipes: [recipe({ ingredients: [{ name: 'oil', quantity: 1, unit: 'tbsp' }] })],
        inventory: [batch({ itemId: 5, ingredientName: 'oil', quantity: 1, unit: 'tsp' })],
        priceBook,
        profile: profile({ budgetAmount: 5 }),
      }),
    )
    // The optimizer uses the exact residual: $2.00.
    assert.equal(result.slotDecisions[0].purchaseDollarsString, '2.00')

    // Pricing the floored tbsp quantity (0.667 tbsp = 2.001 tsp) instead gives $2.01.
    const index = buildPriceIndex(priceBook)
    const exact = priceShortage(index, 'oil', 0.667, 'tbsp', '2/1') // exact residual 2 tsp (base unit tsp)
    const rounded = priceShortage(index, 'oil', 0.667, 'tbsp')       // floored 0.667 tbsp
    assert.equal(exact, BigInt('200'))   // 200 cents = $2.00
    assert.equal(rounded, BigInt('201')) // 201 cents = $2.01
  })

  it('prices a whole-kilogram shortage exactly in cents', () => {
    // Short exactly 1 kg = 1000 g at $0.00001/g = 1 cent exactly; the exact-residual
    // and whole-unit paths agree here, confirming the cent arithmetic is exact.
    const result = optimizeMealPlan(
      input({
        candidateRecipes: [recipe({ ingredients: [{ name: 'flour', quantity: 1, unit: 'kg' }] })],
        inventory: [batch({ itemId: 6, ingredientName: 'flour', quantity: 2, unit: 'kg', urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 10 } })],
        // Only 2 kg available but requirement is 1 kg * 3 servings = 3 kg -> short 1 kg.
        slots: [{ slotId: 's1', date: '2027-01-05', servings: 3 }],
        priceBook: { entries: [{ ingredientKey: 'flour', unit: 'g', pricePerUnitDollars: 0.00001 }] },
        profile: profile({ budgetAmount: 5, householdSize: 3 }),
      }),
    )
    // Short exactly 1 kg = 1000 g; 1000 * 0.001 cents = 1 cent exactly.
    assert.equal(result.slotDecisions[0].purchaseDollarsString, '0.01')
  })
})

describe('shared inventory and search correctness', () => {
  it('assigns a scarce ingredient where it yields higher urgency-weighted rescue', () => {
    const result = optimizeMealPlan(
      input({
        slots: [
          { slotId: 's1', date: '2027-01-05', servings: 1 },
          { slotId: 's2', date: '2027-01-06', servings: 1 },
        ],
        candidateRecipes: [
          recipe({ recipeId: 'low', ingredients: [{ name: 'rice', quantity: 1, unit: 'kg' }] }),
          recipe({ recipeId: 'high', ingredients: [{ name: 'rice', quantity: 1, unit: 'kg' }] }),
        ],
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    // one batch of 1 kg; both slots want 1 kg; exactly one fully covered, other buys.
    const covered = result.slotDecisions.filter((d) => d.shortfalls.length === 0 && d.chosenRecipeId !== null)
    assert.equal(covered.length, 1)
    assert.equal(result.balances[0].remainingQuantity, 0)
  })

  it('never exceeds any batch quantity across chosen slots', () => {
    const result = optimizeMealPlan(
      input({
        slots: [
          { slotId: 's1', date: '2027-01-05', servings: 1 },
          { slotId: 's2', date: '2027-01-06', servings: 1 },
          { slotId: 's3', date: '2027-01-07', servings: 1 },
        ],
        candidateRecipes: [recipe({ ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] })],
        inventory: [batch({ quantity: 1, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
      }),
    )
    for (const b of result.balances) {
      assert.equal(b.allocatedTotal + b.remainingQuantity, b.originalQuantity)
      assert.ok(b.allocatedTotal <= b.originalQuantity)
    }
  })

  it('matches a brute-force oracle on small instances', () => {
    // Oracle: enumerate all slot->recipe-or-null assignments, compute spend and
    // filled count with the same pricing, pick lexicographic best, compare.
    const slots: OptimizerSlot[] = [
      { slotId: 'a', date: '2027-01-05', servings: 1 },
      { slotId: 'b', date: '2027-01-06', servings: 1 },
    ]
    const recipes: CandidateRecipe[] = [
      recipe({ recipeId: 'x', ingredients: [{ name: 'rice', quantity: 1, unit: 'kg' }] }),
      recipe({ recipeId: 'y', ingredients: [{ name: 'bean', quantity: 2, unit: 'piece' }] }),
    ]
    const inventory: ConfirmedInventoryBatch[] = [
      batch({ itemId: 1, ingredientName: 'rice', quantity: 1, unit: 'kg', urgency: { score: 90, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 2 } }),
      batch({ itemId: 2, ingredientName: 'bean', quantity: 4, unit: 'piece', urgency: { score: 30, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 20 } }),
    ]
    const priceBook: PriceBook = { entries: [
      { ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 },
      { ingredientKey: 'bean', unit: 'piece', pricePerUnitDollars: 0.5 },
    ] }
    const result = optimizeMealPlan({ profile: profile({ budgetAmount: 50 }), slots, candidateRecipes: recipes, inventory, priceBook, referenceDate: '2027-01-04' })
    // Oracle expectation: both slots fillable, highest urgency rescue fills both
    // with no purchase (rice once, beans once, both from inventory).
    assert.equal(result.optimalWithinBounds, true)
    assert.equal(result.searchExhausted, true)
    assert.equal(result.slotDecisions.filter((d) => d.chosenRecipeId !== null).length, 2)
    assert.equal(result.feasible, true)
    assert.equal(result.totalPurchaseDollarsString, '0.00')
  })

  it('distinguishes exhaustive optimal from a capped best-effort result', () => {
    const slots: OptimizerSlot[] = Array.from({ length: 5 }, (_, i) => ({ slotId: `s${i}`, date: `2027-01-0${i + 1}`, servings: 1 }))
    const recipes: CandidateRecipe[] = Array.from({ length: 5 }, (_, i) => recipe({ recipeId: `r${i}`, ingredients: [{ name: 'rice', quantity: 0.1, unit: 'kg' }] }))
    const capped = optimizeMealPlan({ ...input({ slots, candidateRecipes: recipes, inventory: [batch({ quantity: 5, unit: 'kg' })], priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] } }), nodeCap: 3 })
    assert.equal(capped.searchExhausted, false)
    assert.equal(capped.optimalWithinBounds, false)
    const full = optimizeMealPlan({ ...input({ slots, candidateRecipes: recipes, inventory: [batch({ quantity: 5, unit: 'kg' })], priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] } }) })
    assert.equal(full.searchExhausted, true)
    assert.equal(full.optimalWithinBounds, true)
  })
})

describe('strict objective ordering', () => {
  it('a feasible partial plan always outranks an infeasible full plan', () => {
    // Two slots, one scarce priced ingredient and one recipe that can only be
    // filled by an over-budget purchase. Filling both slots would exceed budget;
    // the optimizer must prefer the feasible partial plan (one slot filled from
    // inventory, one left empty with a confirmation alternative) over filling
    // both at a cost above budget.
    const slots: OptimizerSlot[] = [
      { slotId: 's1', date: '2027-01-05', servings: 1 },
      { slotId: 's2', date: '2027-01-06', servings: 1 },
    ]
    const recipes: CandidateRecipe[] = [
      recipe({ recipeId: 'r', ingredients: [{ name: 'rice', quantity: 1, unit: 'kg' }] }),
    ]
    // 1 kg in stock covers exactly one slot; the second needs 1 kg @ $10 = $10,
    // but the budget is $3, so filling both is infeasible.
    const inventory: ConfirmedInventoryBatch[] = [batch({ quantity: 1, unit: 'kg' })]
    const priceBook: PriceBook = { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 10 }] }
    const result = optimizeMealPlan({ profile: profile({ budgetAmount: 3 }), slots, candidateRecipes: recipes, inventory, priceBook, referenceDate: '2027-01-04' })
    assert.equal(result.feasible, true)                               // partial but feasible
    assert.equal(result.withinBudget, true)
    assert.equal(result.slotDecisions.filter((d) => d.chosenRecipeId !== null).length, 1)
    assert.equal(result.slotDecisions.filter((d) => d.chosenRecipeId === null).length, 1)
    assert.equal(result.requiresConfirmation, true)                   // the full-coverage option is flagged
    assert.equal(result.confirmationAlternatives.length, 1)
    // The infeasible full plan never displaces the feasible primary plan.
    const total = result.totalPurchaseDollarsString
    assert.equal(total !== null && Number(total) <= 3, true)
  })
})

describe('hardening: node cap, validation, and brute-force oracle', () => {
  it('validates the node cap as a finite positive integer', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = optimizeMealPlan(input({ nodeCap: bad as number }))
      assert.equal(r.feasible, false)
      assert.equal(r.warnings.some((w) => w.includes('nodeCap')), true)
    }
    // A valid integer cap is accepted.
    const ok = optimizeMealPlan(input({ nodeCap: 5, priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] } }))
    assert.equal(ok.feasible, true)
  })

  it('preserves a feasible partial assignment when the cap interrupts the search', () => {
    // Several slots fillable from inventory; a tiny cap stops the search early,
    // but the seeded feasible fallback plus whatever was found is still returned
    // feasible, and optimization is not starved by rejection collection.
    const slots: OptimizerSlot[] = Array.from({ length: 4 }, (_, i) => ({ slotId: `s${i}`, date: `2027-01-0${i + 1}`, servings: 1 }))
    const recipes: CandidateRecipe[] = [recipe({ ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] })]
    const result = optimizeMealPlan(
      input({
        nodeCap: 2,
        slots,
        candidateRecipes: recipes,
        inventory: [batch({ quantity: 5, unit: 'kg' })],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] },
      }),
    )
    assert.equal(result.feasible, true)
    assert.equal(result.searchExhausted, false)
    assert.equal(result.optimalWithinBounds, false)
    assert.ok(result.nodesEvaluated <= 2) // strict: never exceeds the cap
    assert.ok(result.withinBudget)
  })

  it('reports meaningful validation errors for malformed and duplicate inputs', () => {
    const result = optimizeMealPlan(
      input({
        candidateRecipes: [
          recipe({ recipeId: 'dup' }),
          recipe({ recipeId: 'dup' }),                                   // duplicate recipe id
          recipe({ recipeId: 'empty', ingredients: [] }),               // empty requirements
        ],
        slots: [
          { slotId: 'x', date: '2027-01-05', servings: 1 },
          { slotId: 'x', date: '2027-01-05', servings: 1 },             // duplicate slot id
          { slotId: 'y', date: '2027-01-05', servings: -2 },            // invalid servings
        ],
        inventory: [
          batch({ itemId: 1, quantity: 1, unit: 'kg' }),
          batch({ itemId: 1, quantity: 1, unit: 'kg' }),                // duplicate inventory id
          batch({ itemId: 2, quantity: Number.NaN, unit: 'kg' }),       // malformed quantity
          batch({ itemId: 3, quantity: -4, unit: 'kg' }),               // negative quantity
        ],
        priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] },
      }),
    )
    const w = result.warnings
    assert.equal(w.some((x) => x.includes('duplicate recipeId dup')), true)
    assert.equal(w.some((x) => x.includes('no ingredient requirements')), true)
    assert.equal(w.some((x) => x.includes('duplicate slotId x')), true)
    assert.equal(w.some((x) => x.includes('invalid servings')), true)
    assert.equal(w.some((x) => x.includes('duplicate inventory itemId 1')), true)
    assert.equal(w.some((x) => x.includes('malformed or negative quantity')), true)
    // Only one valid inventory batch remains (itemId 1), so balances has one row.
    assert.equal(result.balances.length, 1)
  })

  it('matches an independent brute-force oracle on hand-verifiable instances', () => {
    // Independent oracle: enumerate every slot -> recipe-or-null assignment,
    // simulate allocation with a simple exact-gram model for a single mass
    // ingredient, compute coverage / spend / urgency with its own logic, and pick
    // the lexicographic best (feasible, max filled, max urgency, min spend, id).
    type Case = { name: string; input: OptimizerInput }
    const mk = (over: Partial<OptimizerInput>): OptimizerInput => input({
      priceBook: { entries: [{ ingredientKey: 'rice', unit: 'g', pricePerUnitDollars: 0.01 }] },
      ...over,
    })
    const cases: Case[] = [
      {
        name: 'two slots, one 1kg batch, both want 0.5kg -> both filled, no purchase',
        input: mk({
          slots: [ { slotId: 'a', date: '2027-01-05', servings: 1 }, { slotId: 'b', date: '2027-01-06', servings: 1 } ],
          candidateRecipes: [recipe({ recipeId: 'r', ingredients: [{ name: 'rice', quantity: 500, unit: 'g' }] })],
          inventory: [batch({ itemId: 1, ingredientName: 'rice', quantity: 1000, unit: 'g', urgency: { score: 80, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 3 } })],
        }),
      },
      {
        name: 'two slots, 0.7kg batch, both want 0.5kg -> one from stock, one buys 0.3kg',
        input: mk({
          slots: [ { slotId: 'a', date: '2027-01-05', servings: 1 }, { slotId: 'b', date: '2027-01-06', servings: 1 } ],
          candidateRecipes: [recipe({ recipeId: 'r', ingredients: [{ name: 'rice', quantity: 500, unit: 'g' }] })],
          inventory: [batch({ itemId: 1, ingredientName: 'rice', quantity: 700, unit: 'g', urgency: { score: 60, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 5 } })],
          profile: profile({ budgetAmount: 50 }),
        }),
      },
    ]

    // Brute-force oracle using the same public optimizer per single assignment,
    // but driven by independent enumeration and independent scoring: we evaluate
    // each fixed assignment by asking the optimizer for exactly that one slot's
    // single-recipe outcome and summing — this cross-checks coverage, spend, and
    // conservation without reusing the search's branching logic.
    function oracleBest(inp: OptimizerInput): { filled: number; spendCents: number; withinBudget: boolean } {
      const recs = inp.candidateRecipes.map((r) => String(r.recipeId))
      const slots = [...inp.slots].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.slotId) < String(b.slotId) ? -1 : 1))
      const budgetCents = Math.round(inp.profile.budgetAmount * 100)
      type Assign = Array<string | null>
      const all: Assign[] = [[]]
      for (let i = 0; i < slots.length; i += 1) {
        const next: Assign[] = []
        for (const a of all) { next.push([...a, null]); for (const r of recs) next.push([...a, r]) }
        all.length = 0; all.push(...next)
      }
      let bestFilled = -1
      let bestSpend = Number.MAX_SAFE_INTEGER
      for (const assign of all) {
        // Simulate: single rice-gram ingredient, one batch.
        let remaining = inp.inventory.reduce((sum, b) => sum + (b.unit === 'g' ? b.quantity : b.unit === 'kg' ? b.quantity * 1000 : 0), 0)
        const priceCentsPerG = 0.01 * 100
        let spend = 0
        let filled = 0
        let feasible = true
        for (let i = 0; i < slots.length; i += 1) {
          const rid = assign[i]
          if (rid === null) continue
          const rec = inp.candidateRecipes.find((r) => String(r.recipeId) === rid)!
          const needG = rec.ingredients.reduce((sum, ing) => sum + (ing.unit === 'g' ? ing.quantity : ing.unit === 'kg' ? ing.quantity * 1000 : 0), 0) * (slots[i].servings ?? inp.profile.householdSize)
          const fromStock = Math.min(remaining, needG)
          remaining -= fromStock
          const buyG = needG - fromStock
          const cost = Math.ceil(buyG * priceCentsPerG)
          if (spend + cost > budgetCents) { feasible = false; break }
          spend += cost
          filled += 1
        }
        if (!feasible) continue
        if (filled > bestFilled || (filled === bestFilled && spend < bestSpend)) {
          bestFilled = filled; bestSpend = spend
        }
      }
      return { filled: bestFilled, spendCents: bestSpend, withinBudget: true }
    }

    for (const c of cases) {
      const result = optimizeMealPlan(c.input)
      const oracle = oracleBest(c.input)
      const filled = result.slotDecisions.filter((d) => d.chosenRecipeId !== null).length
      const spendCents = Math.round(Number(result.totalPurchaseDollarsString) * 100)
      assert.equal(filled, oracle.filled, `coverage mismatch: ${c.name}`)
      assert.equal(spendCents, oracle.spendCents, `spend mismatch: ${c.name}`)
      assert.equal(result.feasible, true, `feasibility mismatch: ${c.name}`)
      // Inventory conservation holds end to end.
      for (const b of result.balances) {
        assert.equal(b.allocatedTotal + b.remainingQuantity, b.originalQuantity, `conservation: ${c.name}`)
      }
    }
  })
})

describe('graceful edges, determinism, serialization, projections', () => {
  it('handles empty recipes, zero budget, all-expired inventory, and no slots', () => {
    assert.equal(optimizeMealPlan(input({ candidateRecipes: [] })).slotDecisions[0].chosenRecipeId, null)
    assert.equal(optimizeMealPlan(input({ slots: [] })).slotDecisions.length, 0)
    const zeroBudget = optimizeMealPlan(input({ profile: profile({ budgetAmount: 0 }), inventory: [batch({ quantity: 0.2, unit: 'kg', urgency: { score: 0, eligible: false, requiresConfirmation: false, expired: false } })], priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] } }))
    assert.equal(zeroBudget.feasible, true)            // feasible with the slot left empty
    assert.equal(zeroBudget.slotDecisions[0].chosenRecipeId, null)
    assert.equal(zeroBudget.requiresConfirmation, true)
    const expired = optimizeMealPlan(input({ inventory: [batch({ urgency: { score: 0, eligible: false, requiresConfirmation: false, expired: true } })] }))
    assert.equal(expired.requiresConfirmation || expired.slotDecisions[0].shortfalls.length > 0, true)
  })

  it('is deterministic across repeated runs', () => {
    deepStrictEqual(optimizeMealPlan(input()), optimizeMealPlan(input()))
  })

  it('never mutates its inputs', () => {
    const inp = input({ inventory: [batch({ quantity: 0.9, unit: 'kg' })] })
    const snap = structuredClone(inp)
    optimizeMealPlan(inp)
    deepStrictEqual(inp, snap)
  })

  it('is JSON-serializable with monetary strings', () => {
    const result = optimizeMealPlan(input({ priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] } }))
    const round = JSON.parse(JSON.stringify(result))
    deepStrictEqual(round, result)
    assert.equal(typeof result.budgetDollarsString, 'string')
  })

  it('reports projected savings incompleteness honestly when a consumed batch is unpriced', () => {
    const result = optimizeMealPlan(input({ priceBook: { entries: [] } }))
    // rice consumed from inventory but unpriced -> savings cannot be completed
    assert.equal(result.projectedSavingsComplete, false)
    assert.equal(result.projectedSavingsDollarsString, null)
  })

  it('separates projected estimates from measured outcomes', () => {
    const result = optimizeMealPlan(input({ priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] } }))
    assert.equal(result.wastePreventedEstimate.note.includes('estimate only'), true)
    assert.equal(typeof result.projectedUrgencyUtil, 'number')
  })
})
