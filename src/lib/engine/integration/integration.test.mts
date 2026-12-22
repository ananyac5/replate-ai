import assert from 'node:assert/strict'
import { deepStrictEqual } from 'node:assert'
import { describe, it } from 'node:test'
import { computeUrgencyBatch } from '../urgency/index.ts'
import { allocateIngredients } from '../allocation/index.ts'
import { optimizeMealPlan } from '../optimizer/index.ts'
import type { OptimizedPlan } from '../optimizer/index.ts'
import type { SimulatedBalance } from '../allocation/index.ts'
import { replan } from '../replanning/index.ts'
import type { ReplanEvent, ReplanInput } from '../replanning/index.ts'
import { priceBook, profile, recipes, REF, snapshot, weekInventory, weekSlots } from './fixture.mts'

// --- shared invariant helpers (test-local, no production code) ---
function assertConservation(balances: SimulatedBalance[]): void {
  for (const b of balances) {
    assert.equal(
      Math.round((b.allocatedTotal + b.remainingQuantity) * 1000),
      Math.round(b.originalQuantity * 1000),
      `conservation violated for ${String(b.itemId)}`,
    )
    assert.ok(b.allocatedTotal <= b.originalQuantity + 1e-9, `over-allocation for ${String(b.itemId)}`)
  }
}
function assertWithinBudget(plan: OptimizedPlan): void {
  if (plan.totalPurchaseDollarsString !== null) {
    assert.ok(Number(plan.totalPurchaseDollarsString) <= Number(plan.budgetDollarsString) + 1e-9)
    assert.equal(plan.withinBudget, true)
  }
}

function baseOptimizerInput() {
  return {
    profile: profile(),
    slots: weekSlots(),
    candidateRecipes: recipes(),
    inventory: weekInventory(),
    priceBook: priceBook(),
    referenceDate: REF,
  }
}

function baseReplanInput(o: Partial<ReplanInput> = {}): ReplanInput {
  return {
    previousPlan: { planVersion: 1, slots: weekSlots(), assignments: weekSlots().map((s) => ({ slotId: s.slotId, recipeId: null })) },
    completedOutcomes: [],
    otherActualSpendDollarsString: '0.00',
    snapshot: snapshot(),
    profile: profile(),
    candidateRecipes: recipes(),
    priceBook: priceBook(),
    events: [],
    referenceDate: REF,
    ...o,
  }
}

describe('S1: full-pipeline plan with conservation, budget, dietary, and unpriced handling', () => {
  const plan = optimizeMealPlan(baseOptimizerInput())

  it('produces a feasible, within-budget plan', () => {
    assert.equal(plan.feasible, true)
    assertWithinBudget(plan)
  })
  it('conserves inventory across all batches', () => {
    assertConservation(plan.balances)
  })
  it('never selects the dietary-conflicting decoy recipe', () => {
    assert.equal(plan.slotDecisions.some((d) => String(d.chosenRecipeId) === 'chicken_bowl'), false)
  })
  it('covers every slot and uses multiple inventory batches (no empty feasible plan)', () => {
    // Guards against an empty-but-feasible plan passing the suite: the realistic
    // fixture must actually schedule meals and draw down inventory.
    const filled = plan.slotDecisions.filter((d) => d.chosenRecipeId !== null).length
    assert.equal(filled, 7)
    const usedBatches = plan.balances.filter((b) => b.allocatedTotal > 0)
    assert.ok(usedBatches.length >= 3, `expected multiple batches used, got ${usedBatches.length}`)
    const totalUsed = plan.balances.reduce((s, b) => s + b.allocatedTotal, 0)
    assert.ok(totalUsed > 0, 'expected nonzero total inventory utilization')
  })
  it('allocates fully-covered unpriced inventory without any purchase (controlled fixture)', () => {
    // Controlled: one slot, one recipe needing ONLY milk, milk on hand, unpriced.
    // Allocation is guaranteed, so the assertions are unconditional.
    const r = optimizeMealPlan({
      profile: profile({ dietaryConstraints: [] }),
      slots: [{ slotId: 'm', date: REF, servings: 1 }],
      candidateRecipes: [{ recipeId: 'milkonly', title: 'Milk only', ingredients: [{ name: 'milk', quantity: 0.25, unit: 'l' }] }],
      inventory: [{ itemId: 'milk', ingredientName: 'milk', quantity: 1, unit: 'l', expiresOn: '2027-01-20', urgency: { score: 80, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 10 } }],
      priceBook: { entries: [] }, // milk unpriced
      referenceDate: REF,
    })
    const d = r.slotDecisions.find((x) => String(x.slotId) === 'm')
    const milk = r.balances.find((b) => String(b.itemId) === 'milk')
    // Unconditional: milk IS allocated from inventory, with no purchase and no shortfall.
    assert.equal(d?.chosenRecipeId, 'milkonly')
    assert.equal(milk?.allocatedTotal, 0.25)
    assert.equal(milk?.remainingQuantity, 0.75)
    assert.equal(d?.hasUnpricedPurchase, false)
    assert.equal(d?.purchaseDollarsString, '0.00')
    assert.equal(d?.shortfalls.length, 0)
    assert.equal(r.feasible, true)
    assert.equal(r.withinBudget, true)
    // Projected savings are incomplete because the consumed milk has no price,
    // even though no purchase occurred — these are distinct properties.
    assert.equal(r.projectedSavingsComplete, false)
    assert.equal(r.projectedSavingsDollarsString, null)
  })
  it('ranks higher-urgency utilization as the objective requires (not a chronological claim)', () => {
    // The objective maximizes urgency-weighted utilization, it does not order
    // consumption by date. Assert the actual property: for two otherwise-identical
    // single-slot inputs differing only by which batch a recipe draws, the plan
    // consuming the higher-urgency batch yields the higher projectedUrgencyUtil.
    const common = { profile: profile({ dietaryConstraints: [] }), slots: [{ slotId: 's', date: REF, servings: 1 }], priceBook: { entries: [] }, referenceDate: REF }
    const hi = optimizeMealPlan({ ...common,
      candidateRecipes: [{ recipeId: 'h', title: 'H', ingredients: [{ name: 'spinach', quantity: 100, unit: 'g' }] }],
      inventory: [{ itemId: 'spinach', ingredientName: 'spinach', quantity: 300, unit: 'g', expiresOn: '2027-01-12', urgency: { score: 95, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 2 } }] })
    const lo = optimizeMealPlan({ ...common,
      candidateRecipes: [{ recipeId: 'l', title: 'L', ingredients: [{ name: 'beans', quantity: 1, unit: 'can' }] }],
      inventory: [{ itemId: 'beans', ingredientName: 'beans', quantity: 3, unit: 'can', expiresOn: '2027-06-01', urgency: { score: 10, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 142 } }] })
    assert.ok(hi.projectedUrgencyUtil > lo.projectedUrgencyUtil)
  })
})

describe('S2: determinism and unit-family correctness', () => {
  it('is byte-identical on repeated runs', () => {
    deepStrictEqual(optimizeMealPlan(baseOptimizerInput()), optimizeMealPlan(baseOptimizerInput()))
  })
  it('converts compatible units exactly (0.1 kg requirement draws 100 g)', () => {
    const r = allocateIngredients(
      [{ recipeId: 'x', title: 'X', ingredients: [{ name: 'spinach', quantity: 0.1, unit: 'kg' }] }],
      [{ slotId: 's', date: REF, recipeId: 'x', servings: 1 }],
      [{ itemId: 'spinach', ingredientName: 'spinach', quantity: 300, unit: 'g', urgency: { score: 90, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 2 } }],
    )
    assert.equal(r.lines[0].allocatedQuantity, 100)
    assert.equal(r.lines[0].batchUnit, 'g')
  })
  it('refuses incompatible unit families (cup requirement vs g stock)', () => {
    const r = allocateIngredients(
      [{ recipeId: 'x', title: 'X', ingredients: [{ name: 'spinach', quantity: 1, unit: 'cup' }] }],
      [{ slotId: 's', date: REF, recipeId: 'x', servings: 1 }],
      [{ itemId: 'spinach', ingredientName: 'spinach', quantity: 300, unit: 'g', urgency: { score: 90, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 2 } }],
    )
    assert.equal(r.lines.length, 0)
    assert.equal(r.shortfalls.some((s) => s.reason === 'incompatibleUnits'), true)
  })
  it('urgency recompute is consistent with the batch pipeline', () => {
    const batch = computeUrgencyBatch(
      [{ itemId: 'spinach', name: 'spinach', quantity: 300, unit: 'g', expiresOn: '2027-01-12', storage: 'refrigerator', perishabilityHint: 3 }],
      REF,
    )
    assert.ok(batch.eligible.length + batch.requiresConfirmation.length + batch.excluded.length === 1)
  })
})

describe('S3: adaptive replan after consumption, new groceries, advancing date', () => {
  const prev = { planVersion: 1, slots: weekSlots(), assignments: [
    { slotId: 'd1', recipeId: 'omelette' }, { slotId: 'd2', recipeId: 'tofu_bowl' },
    { slotId: 'd3', recipeId: 'burrito' }, { slotId: 'd4', recipeId: 'burrito' },
    { slotId: 'd5', recipeId: 'burrito' }, { slotId: 'd6', recipeId: 'burrito' }, { slotId: 'd7', recipeId: 'burrito' },
  ] }
  const r = replan(baseReplanInput({
    previousPlan: prev,
    referenceDate: '2027-01-12',
    completedOutcomes: [{ slotId: 'd1', actualSpendDollarsString: '0.60' }, { slotId: 'd2', actualSpendDollarsString: '1.50' }],
    events: [
      { kind: 'consumption', eventId: 'c1', occurredAt: '2027-01-11T12:00:00Z', itemId: 'eggs', quantity: 2, unit: 'piece' },
      { kind: 'inventoryAdded', eventId: 'a1', occurredAt: '2027-01-11T13:00:00Z', batch: { itemId: 'carrots', ingredientName: 'carrots', quantity: 500, unit: 'g', expiresOn: '2027-01-20', urgency: { score: 40, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 8 } } },
    ] as ReplanEvent[],
  }))
  it('locks completed past slots unchanged', () => {
    assert.equal(r.lockedSlots.length, 2)
    assert.deepEqual(r.lockedSlots.map((l) => String(l.slotId)).sort(), ['d1', 'd2'])
  })
  it('only re-optimizes remaining slots d3..d7', () => {
    const ids = r.proposedPlan.slotDecisions.map((d) => String(d.slotId)).sort()
    assert.deepEqual(ids, ['d3', 'd4', 'd5', 'd6', 'd7'])
  })
  it('deducts the new consumption exactly once (eggs 12 -> 10)', () => {
    const eggs = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === 'eggs')
    assert.equal(eggs?.quantity, 10)
  })
  it('excludes milk expired at the advanced reference date via urgency recompute', () => {
    const milk = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === 'milk')
    // milk expires 2027-01-11, reference now 2027-01-12 -> expired
    assert.equal(milk?.urgency.expired, true)
    assert.equal(milk?.urgency.eligible, false)
  })
  it('remaining budget equals budget minus known locked spend', () => {
    assert.equal(r.lockedSpendDollarsString, '2.10')
    assert.equal(r.remainingBudgetDollarsString, '42.90')
  })
  it('never mutates its inputs', () => {
    const inp = baseReplanInput({ previousPlan: prev, referenceDate: '2027-01-12' })
    const snap = structuredClone(inp)
    replan(inp)
    deepStrictEqual(inp, snap)
  })
})

describe('S4: cross-replan continuity, replay protection, stale-event rejection', () => {
  const first = replan(baseReplanInput({
    events: [{ kind: 'consumption', eventId: 'c1', occurredAt: '2027-01-10T08:00:00Z', itemId: 'rice', quantity: 0.5, unit: 'kg' },
             { kind: 'budgetChanged', eventId: 'b-new', occurredAt: '2027-01-10T09:00:00Z', newBudgetDollars: 40 }],
  }))
  it('first replan applies consumption and newer budget', () => {
    const rice = first.authoritativeState.currentInventory.find((b) => String(b.itemId) === 'rice')
    assert.equal(rice?.quantity, 1.5)
  })
  it('second replan ignores a replayed event and an older budget event', () => {
    const second = replan(baseReplanInput({
      profile: profile({ budgetAmount: 40 }),
      snapshot: { snapshotVersion: first.authoritativeState.snapshotVersion, processedEvents: first.authoritativeState.nextProcessedEvents, batches: first.authoritativeState.currentInventory },
      priorState: {
        skippedSlotIds: first.authoritativeState.skippedSlotIds,
        lastBudgetChangeAt: first.authoritativeState.lastBudgetChangeAt,
        lastBudgetEventId: first.authoritativeState.lastBudgetEventId,
        lastDietaryChangeAt: first.authoritativeState.lastDietaryChangeAt,
        lastDietaryEventId: first.authoritativeState.lastDietaryEventId,
      },
      events: [
        { kind: 'consumption', eventId: 'c1', occurredAt: '2027-01-10T08:00:00Z', itemId: 'rice', quantity: 0.5, unit: 'kg' }, // replay
        { kind: 'budgetChanged', eventId: 'b-old', occurredAt: '2027-01-10T07:00:00Z', newBudgetDollars: 99 }, // older, unseen
      ],
    }))
    const rice = second.authoritativeState.currentInventory.find((b) => String(b.itemId) === 'rice')
    assert.equal(rice?.quantity, 1.5) // not deducted twice
    assert.equal(second.appliedEventIds.includes('c1'), false)
    assert.equal(second.supersededEventIds.includes('b-old'), true)
  })
  it('reordered event batches are deep-equal', () => {
    const e1 = { kind: 'consumption', eventId: 'x', occurredAt: '2027-01-10T08:00:00Z', itemId: 'rice', quantity: 0.2, unit: 'kg' } as const
    const e2 = { kind: 'budgetChanged', eventId: 'y', occurredAt: '2027-01-10T09:00:00Z', newBudgetDollars: 30 } as const
    deepStrictEqual(replan(baseReplanInput({ events: [e1, e2] })), replan(baseReplanInput({ events: [e2, e1] })))
  })
})

describe('S5: skipped meals and measured-vs-projected separation', () => {
  const prev = { planVersion: 1, slots: weekSlots(), assignments: weekSlots().map((s) => ({ slotId: s.slotId, recipeId: 'burrito' })) }
  it('does not refill an explicitly skipped slot by default', () => {
    const r = replan(baseReplanInput({ previousPlan: prev, events: [{ kind: 'mealSkipped', eventId: 's', occurredAt: '2027-01-10T06:00:00Z', slotId: 'd4' }] }))
    assert.equal(r.skippedSlots.some((s) => String(s.slotId) === 'd4'), true)
    assert.equal(r.proposedPlan.slotDecisions.some((d) => String(d.slotId) === 'd4'), false)
    assert.equal(r.diffs.some((d) => String(d.slotId) === 'd4' && d.change === 'removed'), true)
  })
  it('refills a skipped slot only when rescheduleSkipped is set', () => {
    const r = replan(baseReplanInput({ previousPlan: prev, rescheduleSkipped: true, events: [{ kind: 'mealSkipped', eventId: 's', occurredAt: '2027-01-10T06:00:00Z', slotId: 'd4' }] }))
    assert.equal(r.proposedPlan.slotDecisions.some((d) => String(d.slotId) === 'd4'), true)
  })
  it('keeps projections distinct from measured outcomes', () => {
    const r = replan(baseReplanInput({ previousPlan: prev }))
    assert.ok(r.measuredNote.includes('estimates') || r.measuredNote.includes('measured'))
    assert.equal(typeof r.projected.urgencyUtil, 'number')
  })
})

describe('S7: overspend honesty with unknown spend', () => {
  it('reports confirmed overspend as a minimum while the total stays unknown', () => {
    const r = replan(baseReplanInput({
      profile: profile({ budgetAmount: 20 }),
      completedOutcomes: [{ slotId: 'd1', actualSpendDollarsString: '30.00' }],
      otherActualSpendDollarsString: null,
    }))
    assert.equal(r.overspent, true)
    assert.equal(r.overspendIsMinimum, true)
    assert.equal(r.overspendDollarsString, '10.00')
    assert.equal(r.remainingBudgetKnown, false)
    assert.equal(r.remainingBudgetDollarsString, null)
    assert.equal(r.withinBudgetOverall, false)
  })
})
