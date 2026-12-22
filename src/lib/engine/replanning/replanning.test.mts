import assert from 'node:assert/strict'
import { deepStrictEqual } from 'node:assert'
import { describe, it } from 'node:test'
import { fingerprintEvent, replan } from './index.ts'
import type {
  InventorySnapshot,
  PreviousPlan,
  ReplanEvent,
  ReplanInput,
} from './index.ts'
import type { CandidateRecipe, ConfirmedInventoryBatch, OptimizerProfile } from '../optimizer/index.ts'

const REF = '2027-01-10'

function profile(o: Partial<OptimizerProfile> = {}): OptimizerProfile {
  return { budgetAmount: 50, budgetPeriod: 'weekly', householdSize: 1, dietaryConstraints: [], ...o }
}
function batch(o: Partial<ConfirmedInventoryBatch> = {}): ConfirmedInventoryBatch {
  return {
    itemId: 1, ingredientName: 'rice', quantity: 1, unit: 'kg', expiresOn: '2027-01-31',
    urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 10 },
    ...o,
  }
}
function recipe(o: Partial<CandidateRecipe> = {}): CandidateRecipe {
  return { recipeId: 'r1', title: 'Rice', ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }], ...o }
}
function snapshot(o: Partial<InventorySnapshot> = {}): InventorySnapshot {
  return { snapshotVersion: 1, processedEvents: [], batches: [batch()], ...o }
}
function prevPlan(o: Partial<PreviousPlan> = {}): PreviousPlan {
  return {
    planVersion: 1,
    slots: [
      { slotId: 'past', date: '2027-01-05', servings: 1 },
      { slotId: 'future', date: '2027-01-12', servings: 1 },
    ],
    assignments: [
      { slotId: 'past', recipeId: 'r1' },
      { slotId: 'future', recipeId: 'r1' },
    ],
    ...o,
  }
}
function input(o: Partial<ReplanInput> = {}): ReplanInput {
  return {
    previousPlan: prevPlan(),
    completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }],
    otherActualSpendDollarsString: '0.00', // known zero; null would mean UNKNOWN
    snapshot: snapshot(),
    profile: profile(),
    candidateRecipes: [recipe()],
    priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] },
    events: [],
    referenceDate: REF,
    ...o,
  }
}

describe('freeze boundary and single-channel accounting', () => {
  it('locks completed past slots and only optimizes the future', () => {
    const r = replan(input())
    assert.equal(r.lockedSlots.length, 1)
    assert.equal(r.lockedSlots[0].slotId, 'past')
    assert.equal(r.proposedPlan.slotDecisions.length, 1)
    assert.equal(r.proposedPlan.slotDecisions[0].slotId, 'future')
  })

  it('deducts a new consumption event once and never re-deducts completed-meal consumption', () => {
    // Snapshot already nets completed consumption. A new event removes 0.3 kg.
    const r = replan(input({
      snapshot: snapshot({ batches: [batch({ quantity: 1 })] }),
      events: [{ kind: 'consumption', eventId: 'e1', occurredAt: '2027-01-09T00:00:00Z', itemId: 1, quantity: 0.3, unit: 'kg' }],
    }))
    const inv = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(inv?.quantity, 0.7) // 1 - 0.3, exactly once
  })

  it('proposed allocations do not reduce authoritative physical inventory', () => {
    const r = replan(input({ snapshot: snapshot({ batches: [batch({ quantity: 1 })] }) }))
    const inv = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    // Current inventory reflects events only, not the proposed future allocation.
    assert.equal(inv?.quantity, 1)
  })
})

describe('consumption validation (explicit rejection, no silent clamp)', () => {
  it('rejects excessive consumption rather than clamping', () => {
    const r = replan(input({
      snapshot: snapshot({ batches: [batch({ quantity: 0.5 })] }),
      events: [{ kind: 'consumption', eventId: 'e1', occurredAt: '2027-01-09T00:00:00Z', itemId: 1, quantity: 2, unit: 'kg' }],
    }))
    assert.equal(r.warnings.some((w) => w.includes('exceeds the recorded balance')), true)
    assert.equal(r.appliedEventIds.includes('e1'), false)
    const inv = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(inv?.quantity, 0.5) // unchanged, not clamped to 0
  })

  it('rejects unknown item, non-positive quantity, and mismatched unit', () => {
    const r = replan(input({
      events: [
        { kind: 'consumption', eventId: 'u', occurredAt: '2027-01-09T00:00:00Z', itemId: 99, quantity: 1, unit: 'kg' },
        { kind: 'consumption', eventId: 'z', occurredAt: '2027-01-09T00:00:01Z', itemId: 1, quantity: 0, unit: 'kg' },
        { kind: 'consumption', eventId: 'm', occurredAt: '2027-01-09T00:00:02Z', itemId: 1, quantity: 0.1, unit: 'g' },
      ],
    }))
    assert.equal(r.warnings.some((w) => w.includes('unknown itemId')), true)
    assert.equal(r.warnings.some((w) => w.includes('non-positive')), true)
    assert.equal(r.warnings.some((w) => w.includes('unit must equal the batch unit')), true)
    assert.deepEqual(r.appliedEventIds, [])
  })
})

describe('spend accounting and overspend honesty', () => {
  it('uses actuals and reports remaining budget', () => {
    const r = replan(input({
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '12.00' }],
    }))
    assert.equal(r.lockedSpendDollarsString, '12.00')
    assert.equal(r.remainingBudgetKnown, true)
    assert.equal(r.remainingBudgetDollarsString, '38.00')
  })

  it('marks remaining budget unknown when any actual spend is unknown', () => {
    const r = replan(input({
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: null }],
    }))
    assert.equal(r.remainingBudgetKnown, false)
    assert.equal(r.remainingBudgetDollarsString, null)
    assert.equal(r.withinBudgetOverall, false)
  })

  it('reports historical overspend without claiming overall compliance', () => {
    const r = replan(input({
      profile: profile({ budgetAmount: 10 }),
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '25.00' }],
    }))
    assert.equal(r.overspent, true)
    assert.equal(r.overspendDollarsString, '15.00')
    assert.equal(r.remainingBudgetDollarsString, '0.00')
    assert.equal(r.withinBudgetOverall, false)
  })

  it('flags duplicate completed outcomes and malformed amounts', () => {
    const r = replan(input({
      completedOutcomes: [
        { slotId: 'past', actualSpendDollarsString: '5.00' },
        { slotId: 'past', actualSpendDollarsString: '7.00' },
      ],
      otherActualSpendDollarsString: 'not-a-number',
    }))
    assert.equal(r.warnings.some((w) => w.includes('duplicate completed outcome')), true)
    assert.equal(r.warnings.some((w) => w.includes('otherActualSpend is malformed')), true)
    assert.equal(r.remainingBudgetKnown, false)
  })
})

describe('event ordering, supersession, and conflicts', () => {
  it('applies last-writer-by-timestamp for multiple budget and dietary changes', () => {
    const r = replan(input({
      events: [
        { kind: 'budgetChanged', eventId: 'b1', occurredAt: '2027-01-08T00:00:00Z', newBudgetDollars: 30 },
        { kind: 'budgetChanged', eventId: 'b2', occurredAt: '2027-01-09T00:00:00Z', newBudgetDollars: 40 },
        { kind: 'dietaryChanged', eventId: 'd1', occurredAt: '2027-01-08T00:00:00Z', constraints: ['vegan'] },
        { kind: 'dietaryChanged', eventId: 'd2', occurredAt: '2027-01-09T00:00:00Z', constraints: ['nut-free'] },
      ],
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }],
    }))
    assert.equal(r.remainingBudgetDollarsString, '40.00')          // latest budget
    assert.equal(r.authoritativeState.profile.dietaryConstraints.join(','), 'nut-free') // latest diet
    assert.equal(r.supersededEventIds.includes('b1'), true)
    assert.equal(r.supersededEventIds.includes('d1'), true)
  })

  it('rejects conflicting payloads sharing one eventId within a batch', () => {
    const r = replan(input({
      events: [
        { kind: 'budgetChanged', eventId: 'x', occurredAt: '2027-01-08T00:00:00Z', newBudgetDollars: 30 },
        { kind: 'budgetChanged', eventId: 'x', occurredAt: '2027-01-09T00:00:00Z', newBudgetDollars: 40 },
      ],
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }],
    }))
    assert.equal(r.conflictingEventIds.includes('x'), true)
  })

  it('reordered event batches produce identical results', () => {
    const events: ReplanEvent[] = [
      { kind: 'consumption', eventId: 'e1', occurredAt: '2027-01-08T00:00:00Z', itemId: 1, quantity: 0.1, unit: 'kg' },
      { kind: 'budgetChanged', eventId: 'b1', occurredAt: '2027-01-09T00:00:00Z', newBudgetDollars: 40 },
    ]
    const a = replan(input({ events, completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }] }))
    const b = replan(input({ events: [...events].reverse(), completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }] }))
    deepStrictEqual(a, b)
  })
})

describe('cross-replan idempotency and state continuity', () => {
  it('does not re-apply an event already in processedEvents', () => {
    const e: ReplanEvent = { kind: 'consumption', eventId: 'e1', occurredAt: '2027-01-08T00:00:00Z', itemId: 1, quantity: 0.2, unit: 'kg' }
    const first = replan(input({ events: [e], snapshot: snapshot({ batches: [batch({ quantity: 1 })] }) }))
    const invA = first.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(invA?.quantity, 0.8)
    // Carry forward the advanced processed set and the current inventory as the next snapshot.
    const second = replan(input({
      events: [e],
      snapshot: {
        snapshotVersion: first.authoritativeState.snapshotVersion,
        processedEvents: first.authoritativeState.nextProcessedEvents,
        batches: first.authoritativeState.currentInventory,
      },
    }))
    const invB = second.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(invB?.quantity, 0.8) // unchanged; event not applied twice
    assert.equal(second.appliedEventIds.includes('e1'), false)
  })

  it('detects a conflicting payload for an already-processed id across replans', () => {
    const e1: ReplanEvent = { kind: 'budgetChanged', eventId: 'b', occurredAt: '2027-01-08T00:00:00Z', newBudgetDollars: 30 }
    const first = replan(input({ events: [e1], completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }] }))
    const e1b: ReplanEvent = { kind: 'budgetChanged', eventId: 'b', occurredAt: '2027-01-08T00:00:00Z', newBudgetDollars: 99 }
    const second = replan(input({
      events: [e1b],
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }],
      snapshot: { snapshotVersion: first.authoritativeState.snapshotVersion, processedEvents: first.authoritativeState.nextProcessedEvents, batches: first.authoritativeState.currentInventory },
    }))
    assert.equal(second.conflictingEventIds.includes('b'), true)
  })

  it('advances snapshot version and preserves processed records', () => {
    const r = replan(input({ events: [{ kind: 'urgencyChanged', eventId: 'u1', occurredAt: '2027-01-09T00:00:00Z' }] }))
    assert.equal(r.authoritativeState.snapshotVersion, 2)
    assert.equal(r.authoritativeState.nextProcessedEvents.some((p) => p.eventId === 'u1'), true)
  })
})

describe('skipped, elapsed, and completed distinctions', () => {
  it('does not refill an explicitly skipped slot by default', () => {
    const r = replan(input({
      events: [{ kind: 'mealSkipped', eventId: 's1', occurredAt: '2027-01-09T00:00:00Z', slotId: 'future' }],
    }))
    assert.equal(r.skippedSlots.some((s) => s.slotId === 'future'), true)
    assert.equal(r.proposedPlan.slotDecisions.some((d) => String(d.slotId) === 'future'), false)
    assert.equal(r.diffs.some((d) => d.slotId === 'future' && d.change === 'removed'), true)
  })

  it('refills a skipped slot only when rescheduleSkipped is set', () => {
    const r = replan(input({
      rescheduleSkipped: true,
      events: [{ kind: 'mealSkipped', eventId: 's1', occurredAt: '2027-01-09T00:00:00Z', slotId: 'future' }],
    }))
    assert.equal(r.proposedPlan.slotDecisions.some((d) => String(d.slotId) === 'future'), true)
  })

  it('flags an elapsed unrecorded slot without assuming completion', () => {
    const r = replan(input({
      previousPlan: {
        planVersion: 1,
        slots: [ { slotId: 'elapsed', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 1 } ],
        assignments: [ { slotId: 'elapsed', recipeId: 'r1' }, { slotId: 'future', recipeId: 'r1' } ],
      },
      completedOutcomes: [], // nothing completed
    }))
    assert.equal(r.unrecordedElapsedSlots.some((s) => s.slotId === 'elapsed'), true)
    assert.equal(r.lockedSpendDollarsString, '0.00')
  })
})

describe('stability policy', () => {
  it('retains the previous recipe at a genuine tie', () => {
    // Two equivalent recipes; previous chose r2. With a stability hint, the tie
    // resolves to r2 instead of the id-ordered r1.
    const r = replan(input({
      previousPlan: {
        planVersion: 1,
        slots: [ { slotId: 'past', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 1 } ],
        assignments: [ { slotId: 'past', recipeId: 'r1' }, { slotId: 'future', recipeId: 'r2' } ],
      },
      candidateRecipes: [
        recipe({ recipeId: 'r1', ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] }),
        recipe({ recipeId: 'r2', ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] }),
      ],
    }))
    const future = r.proposedPlan.slotDecisions.find((d) => String(d.slotId) === 'future')
    assert.equal(String(future?.chosenRecipeId), 'r2')
    assert.equal(r.proposedPlan.stabilityApplied, true)
    assert.equal(r.diffs.some((d) => d.slotId === 'future' && d.change === 'retained'), true)
  })

  it('does not claim stability changed the winner when it did not', () => {
    const r = replan(input()) // previous r1, only candidate r1; r1 wins on merit
    assert.equal(r.proposedPlan.stabilityApplied, false)
  })
})

describe('evidence-only explanations', () => {
  it('attributes a dietary replacement to a verified pinned evaluation', () => {
    const r = replan(input({
      profile: profile({ dietaryConstraints: ['vegan'] }),
      previousPlan: {
        planVersion: 1,
        slots: [ { slotId: 'past', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 1 } ],
        assignments: [ { slotId: 'past', recipeId: 'meat' }, { slotId: 'future', recipeId: 'meat' } ],
      },
      candidateRecipes: [
        recipe({ recipeId: 'meat', conflictsWith: ['vegan'], ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] }),
        recipe({ recipeId: 'veg', compatibleWith: ['vegan'], ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] }),
      ],
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }],
    }))
    const d = r.diffs.find((x) => x.slotId === 'future')
    assert.equal(d?.change, 'replaced')
    assert.equal(d?.evidenceSource, 'pinnedEvaluation')
    assert.equal(d?.reasons.some((x) => x.includes('dietary')), true)
  })

  it('labels explanations incomplete when the search allowance is exhausted', () => {
    // nodeCap=1 exhausts the allowance during optimization; pinned evidence is
    // then unavailable and the diff is marked incomplete.
    const r = replan(input({
      nodeCap: 1,
      previousPlan: {
        planVersion: 1,
        slots: [ { slotId: 'past', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 1 } ],
        assignments: [ { slotId: 'past', recipeId: 'a' }, { slotId: 'future', recipeId: 'a' } ],
      },
      candidateRecipes: [
        recipe({ recipeId: 'a', ingredients: [{ name: 'rice', quantity: 5, unit: 'kg' }] }), // short -> replaced/removed
        recipe({ recipeId: 'b', ingredients: [{ name: 'rice', quantity: 0.1, unit: 'kg' }] }),
      ],
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '0.00' }],
    }))
    const d = r.diffs.find((x) => x.slotId === 'future')
    if (d && (d.change === 'replaced' || d.change === 'removed')) {
      assert.equal(d.incompleteDueToSearchCap, true)
    }
    assert.equal(r.proposedPlan.optimalWithinBounds, false)
  })
})

describe('conservation, immutability, determinism, serialization', () => {
  it('never mutates its inputs', () => {
    const inp = input({ events: [{ kind: 'consumption', eventId: 'e1', occurredAt: '2027-01-09T00:00:00Z', itemId: 1, quantity: 0.2, unit: 'kg' }] })
    const snap = structuredClone(inp)
    replan(inp)
    deepStrictEqual(inp, snap)
  })

  it('conserves inventory across a two-replan sequence (no double counting)', () => {
    const e: ReplanEvent = { kind: 'consumption', eventId: 'e1', occurredAt: '2027-01-08T00:00:00Z', itemId: 1, quantity: 0.4, unit: 'kg' }
    const first = replan(input({ events: [e], snapshot: snapshot({ batches: [batch({ quantity: 1 })] }) }))
    const second = replan(input({
      events: [],
      snapshot: { snapshotVersion: first.authoritativeState.snapshotVersion, processedEvents: first.authoritativeState.nextProcessedEvents, batches: first.authoritativeState.currentInventory },
    }))
    const inv = second.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(inv?.quantity, 0.6) // consumed exactly 0.4 once across both replans
  })

  it('is deterministic and JSON-serializable', () => {
    const a = replan(input())
    const b = replan(input())
    deepStrictEqual(a, b)
    const round = JSON.parse(JSON.stringify(a))
    deepStrictEqual(round, a)
  })

  it('exposes projections separately from measured outcomes', () => {
    const r = replan(input())
    assert.equal(r.measuredNote.includes('estimates'), true)
    assert.equal(typeof r.projected.urgencyUtil, 'number')
  })

  it('REGRESSION 1c: an older, previously-unseen budget event cannot overwrite a newer setting across replans', () => {
    // First replan sets the budget via a NEWER event (occurredAt 01-09).
    const first = replan(input({
      events: [{ kind: 'budgetChanged', eventId: 'new', occurredAt: '2027-01-09T00:00:00Z', newBudgetDollars: 40 }],
    }))
    assert.equal(first.remainingBudgetDollarsString, '40.00')
    // Second replan sees an OLDER, previously-unseen event (occurredAt 01-07).
    // It must NOT overwrite the newer $40 setting carried in priorState.
    const second = replan(input({
      profile: profile({ budgetAmount: 40 }), // reflects the carried-forward setting
      events: [{ kind: 'budgetChanged', eventId: 'old', occurredAt: '2027-01-07T00:00:00Z', newBudgetDollars: 99 }],
      snapshot: { snapshotVersion: first.authoritativeState.snapshotVersion, processedEvents: first.authoritativeState.nextProcessedEvents, batches: first.authoritativeState.currentInventory },
      priorState: {
        skippedSlotIds: first.authoritativeState.skippedSlotIds,
        lastBudgetChangeAt: first.authoritativeState.lastBudgetChangeAt,
        lastBudgetEventId: first.authoritativeState.lastBudgetEventId,
        lastDietaryChangeAt: first.authoritativeState.lastDietaryChangeAt,
        lastDietaryEventId: first.authoritativeState.lastDietaryEventId,
      },
    }))
    assert.equal(second.remainingBudgetDollarsString, '40.00') // NOT 99
    assert.equal(second.supersededEventIds.includes('old'), true)
    assert.equal(second.authoritativeState.lastBudgetChangeAt, '2027-01-09T00:00:00Z')
  })

  it('REGRESSION 1d: an older, previously-unseen dietary event cannot overwrite a newer setting across replans', () => {
    const first = replan(input({
      events: [{ kind: 'dietaryChanged', eventId: 'newd', occurredAt: '2027-01-09T00:00:00Z', constraints: ['vegan'] }],
    }))
    assert.equal(first.authoritativeState.profile.dietaryConstraints.join(','), 'vegan')
    const second = replan(input({
      profile: profile({ dietaryConstraints: ['vegan'] }),
      events: [{ kind: 'dietaryChanged', eventId: 'oldd', occurredAt: '2027-01-07T00:00:00Z', constraints: ['nut-free'] }],
      snapshot: { snapshotVersion: first.authoritativeState.snapshotVersion, processedEvents: first.authoritativeState.nextProcessedEvents, batches: first.authoritativeState.currentInventory },
      priorState: {
        lastDietaryChangeAt: first.authoritativeState.lastDietaryChangeAt,
        lastDietaryEventId: first.authoritativeState.lastDietaryEventId,
      },
    }))
    assert.equal(second.authoritativeState.profile.dietaryConstraints.join(','), 'vegan') // NOT nut-free
    assert.equal(second.supersededEventIds.includes('oldd'), true)
  })

  it('REGRESSION 2b: known overspend lower bound is reported when the total is unknown', () => {
    // $20 budget, $30 known completed spend, unknown additional spend.
    const r = replan(input({
      profile: profile({ budgetAmount: 20 }),
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '30.00' }],
      otherActualSpendDollarsString: null, // unknown total
    }))
    assert.equal(r.remainingBudgetKnown, false)        // exact total still uncertain
    assert.equal(r.remainingBudgetDollarsString, null)
    assert.equal(r.overspent, true)                    // confirmed from the known lower bound
    assert.equal(r.overspendIsMinimum, true)
    assert.equal(r.overspendDollarsString, '10.00')    // at least $30 - $20
    assert.equal(r.withinBudgetOverall, false)
  })

  it('REGRESSION 1a: an identical duplicate consumption event in one batch deducts exactly once', () => {
    const e: ReplanEvent = { kind: 'consumption', eventId: 'dup', occurredAt: '2027-01-08T00:00:00Z', itemId: 1, quantity: 0.3, unit: 'kg' }
    const r = replan(input({ snapshot: snapshot({ batches: [batch({ quantity: 1 })] }), events: [e, { ...e }] }))
    const inv = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(inv?.quantity, 0.7) // 1 - 0.3 once, not 0.4
    assert.equal(r.appliedEventIds.filter((x) => x === 'dup').length, 1)
  })

  it('REGRESSION 1b: conflicting payloads under one id are both rejected regardless of order', () => {
    const lo: ReplanEvent = { kind: 'budgetChanged', eventId: 'c', occurredAt: '2027-01-08T00:00:00Z', newBudgetDollars: 30 }
    const hi: ReplanEvent = { kind: 'budgetChanged', eventId: 'c', occurredAt: '2027-01-09T00:00:00Z', newBudgetDollars: 40 }
    const forward = replan(input({ events: [lo, hi] }))
    const reverse = replan(input({ events: [hi, lo] }))
    assert.equal(forward.conflictingEventIds.includes('c'), true)
    assert.equal(reverse.conflictingEventIds.includes('c'), true)
    assert.equal(forward.appliedEventIds.includes('c'), false)
    assert.equal(reverse.appliedEventIds.includes('c'), false)
    // Budget unchanged by the rejected id: stays at the profile default of 50.
    assert.equal(forward.remainingBudgetDollarsString, '50.00')
    deepStrictEqual(forward.conflictingEventIds, reverse.conflictingEventIds)
  })

  it('REGRESSION 2: skipped-slot state persists across separate replan calls via priorState', () => {
    const first = replan(input({
      events: [{ kind: 'mealSkipped', eventId: 's1', occurredAt: '2027-01-09T00:00:00Z', slotId: 'future' }],
    }))
    assert.equal(first.skippedSlots.some((s) => s.slotId === 'future'), true)
    // Second call carries the event id forward (so the skip event is not re-applied)
    // AND priorState.skippedSlotIds so the slot stays skipped, not refilled.
    const second = replan(input({
      events: [],
      snapshot: { snapshotVersion: first.authoritativeState.snapshotVersion, processedEvents: first.authoritativeState.nextProcessedEvents, batches: first.authoritativeState.currentInventory },
      priorState: { skippedSlotIds: first.authoritativeState.skippedSlotIds },
    }))
    assert.equal(second.skippedSlots.some((s) => s.slotId === 'future'), true)
    assert.equal(second.proposedPlan.slotDecisions.some((d) => String(d.slotId) === 'future'), false)
  })

  it('REGRESSION 3: urgency is recomputed from the current reference date; stale eligibility is not reused', () => {
    // Snapshot claims the batch is eligible with a future daysLeft, but its real
    // expiry is BEFORE the reference date. Recompute must mark it expired and
    // exclude it, so a recipe needing it cannot be covered from inventory.
    const r = replan(input({
      referenceDate: '2027-01-10',
      previousPlan: {
        planVersion: 1,
        slots: [{ slotId: 'past', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 1 }],
        assignments: [{ slotId: 'past', recipeId: 'r1' }, { slotId: 'future', recipeId: 'r1' }],
      },
      snapshot: snapshot({ batches: [{
        itemId: 1, ingredientName: 'rice', quantity: 1, unit: 'kg', expiresOn: '2027-01-06', // already expired at ref
        storage: 'refrigerator', perishabilityHint: 2, purchasedAt: '2027-01-01',
        urgency: { score: 90, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 10 }, // STALE
      }] }),
      priceBook: { entries: [] }, // unpriced, so if wrongly eligible it would be covered free
    }))
    // Because recompute marks it expired/ineligible, the future slot cannot be
    // covered from inventory and the rice purchase is unpriced -> not feasible fill.
    const inv = r.authoritativeState.currentInventory.find((b) => String(b.itemId) === '1')
    assert.equal(inv?.urgency.expired, true)
    assert.equal(inv?.urgency.eligible, false)
    assert.equal(r.proposedPlan.slotDecisions.find((d) => String(d.slotId) === 'future')?.chosenRecipeId ?? null, null)
  })

  it('REGRESSION 4: null otherActualSpend means unknown, not zero; known lower bound retained', () => {
    const unknown = replan(input({
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '5.00' }],
      otherActualSpendDollarsString: null,
    }))
    assert.equal(unknown.remainingBudgetKnown, false)
    assert.equal(unknown.remainingBudgetDollarsString, null)
    assert.equal(unknown.withinBudgetOverall, false)
    // A known zero is distinct from unknown.
    const knownZero = replan(input({
      completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: '5.00' }],
      otherActualSpendDollarsString: '0.00',
    }))
    assert.equal(knownZero.remainingBudgetKnown, true)
    assert.equal(knownZero.remainingBudgetDollarsString, '45.00')
  })

  it('REGRESSION 4b: malformed monetary strings are rejected strictly', () => {
    for (const bad of ['', '-5.00', '5.001', 'abc', '5.']) {
      const r = replan(input({ completedOutcomes: [{ slotId: 'past', actualSpendDollarsString: bad }] }))
      assert.equal(r.remainingBudgetKnown, false)
    }
  })

  it('REGRESSION 5: capped/unknown-price replacement does not claim unaffordability or a superior score', () => {
    const r = replan(input({
      nodeCap: 1, // force a capped search
      previousPlan: {
        planVersion: 1,
        slots: [{ slotId: 'past', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 1 }],
        assignments: [{ slotId: 'past', recipeId: 'a' }, { slotId: 'future', recipeId: 'a' }],
      },
      candidateRecipes: [
        recipe({ recipeId: 'a', ingredients: [{ name: 'rice', quantity: 5, unit: 'kg' }] }),
        recipe({ recipeId: 'b', ingredients: [{ name: 'rice', quantity: 0.1, unit: 'kg' }] }),
      ],
      priceBook: { entries: [] }, // unknown price
    }))
    const d = r.diffs.find((x) => x.slotId === 'future')
    if (d && (d.change === 'replaced' || d.change === 'removed')) {
      assert.equal(d.incompleteDueToSearchCap, true)
      assert.equal(d.reasons.some((x) => x.includes('would require a purchase beyond the remaining budget')), false)
      assert.equal(d.reasons.some((x) => x.includes('scored higher on the optimization objective')), false)
    }
  })

  it('REGRESSION 5b: pinned evaluation preserves the slot servings', () => {
    // With servings 3 and a dietary conflict on the previous recipe, the pinned
    // evaluation must still attribute the dietary reason (servings must not break it).
    const r = replan(input({
      profile: profile({ dietaryConstraints: ['vegan'], householdSize: 1 }),
      previousPlan: {
        planVersion: 1,
        slots: [{ slotId: 'past', date: '2027-01-05', servings: 1 }, { slotId: 'future', date: '2027-01-12', servings: 3 }],
        assignments: [{ slotId: 'past', recipeId: 'meat' }, { slotId: 'future', recipeId: 'meat' }],
      },
      candidateRecipes: [
        recipe({ recipeId: 'meat', conflictsWith: ['vegan'], ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] }),
        recipe({ recipeId: 'veg', compatibleWith: ['vegan'], ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] }),
      ],
      snapshot: snapshot({ batches: [batch({ quantity: 2 })] }),
    }))
    const d = r.diffs.find((x) => x.slotId === 'future')
    assert.equal(d?.evidenceSource, 'pinnedEvaluation')
    assert.equal(d?.reasons.some((x) => x.includes('dietary')), true)
  })

  it('reports the total shared evaluation count across optimization and explanations', () => {
    const r = replan(input())
    assert.equal(typeof r.totalNodesEvaluated, 'number')
    assert.ok(r.totalNodesEvaluated >= r.proposedPlan.nodesEvaluated)
  })

  it('fingerprint ignores eventId but includes occurredAt and all state fields', () => {
    // Same payload and timestamp, different eventId -> identical fingerprint.
    const a = fingerprintEvent({ kind: 'budgetChanged', eventId: 'x', occurredAt: '2027-01-01T00:00:00Z', newBudgetDollars: 30 })
    const b = fingerprintEvent({ kind: 'budgetChanged', eventId: 'y', occurredAt: '2027-01-01T00:00:00Z', newBudgetDollars: 30 })
    assert.equal(a, b)
    // Different timestamp -> different fingerprint (timestamp is part of identity).
    const c = fingerprintEvent({ kind: 'budgetChanged', eventId: 'x', occurredAt: '2027-02-02T00:00:00Z', newBudgetDollars: 30 })
    assert.notEqual(a, c)
    // Different state field -> different fingerprint.
    const d = fingerprintEvent({ kind: 'budgetChanged', eventId: 'x', occurredAt: '2027-01-01T00:00:00Z', newBudgetDollars: 40 })
    assert.notEqual(a, d)
  })
})
