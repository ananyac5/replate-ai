import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { optimizeMealPlan } from '../optimizer/index.ts'
import type { CandidateRecipe, ConfirmedInventoryBatch, OptimizerInput, OptimizerSlot } from '../optimizer/index.ts'
import { replan } from '../replanning/index.ts'
import { profile, recipes, REF, snapshot, weekSlots } from './fixture.mts'

// ---------------------------------------------------------------------------
// S6: budget-period boundary vs advancing reference date
// ---------------------------------------------------------------------------
describe('S6: budget period boundary is distinct from the advancing reference date', () => {
  function slotsFrom(start: string, days: number): OptimizerSlot[] {
    const out: OptimizerSlot[] = []
    const base = Date.parse(start)
    for (let i = 0; i < days; i += 1) {
      out.push({ slotId: `s${i}`, date: new Date(base + i * 86_400_000).toISOString().slice(0, 10), servings: 1 })
    }
    return out
  }
  const inv: ConfirmedInventoryBatch[] = [{ itemId: 'rice', ingredientName: 'rice', quantity: 10, unit: 'kg', expiresOn: '2027-12-31', urgency: { score: 30, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 300 } }]
  const recs: CandidateRecipe[] = [{ recipeId: 'r', title: 'R', ingredients: [{ name: 'rice', quantity: 0.1, unit: 'kg' }] }]
  const base = (o: Partial<OptimizerInput>): OptimizerInput => ({ profile: profile({ dietaryConstraints: [] }), slots: [], candidateRecipes: recs, inventory: inv, priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] }, referenceDate: REF, ...o })

  it('rejects a weekly horizon spanning 8 days from the reference date', () => {
    const r = optimizeMealPlan(base({ slots: slotsFrom(REF, 8), profile: profile({ budgetPeriod: 'weekly', dietaryConstraints: [] }) }))
    assert.equal(r.feasible, false)
    assert.equal(r.warnings.some((w) => w.includes('exceeds')), true)
  })
  it('accepts a weekly horizon spanning exactly 7 days', () => {
    const r = optimizeMealPlan(base({ slots: slotsFrom(REF, 7), profile: profile({ budgetPeriod: 'weekly', dietaryConstraints: [] }) }))
    assert.equal(r.feasible, true)
  })

  it('advancing the reference date in replan does NOT silently reset the period or extend the funded horizon', () => {
    // Previous plan has a 7-day week. We advance the reference date by 3 days and
    // provide slots that now reach 9 days past the NEW reference date. A weekly
    // budget must still bound the horizon to 7 days from the new reference date,
    // so the far slots push the span past the period and the plan is rejected —
    // the period is not silently re-based to admit a longer funded horizon.
    const advancedRef = '2027-01-13'
    const slots = slotsFrom('2027-01-13', 9) // 9-day span from the new reference date
    const prev = { planVersion: 1, slots, assignments: slots.map((s) => ({ slotId: s.slotId, recipeId: null })) }
    const r = replan({
      previousPlan: prev,
      completedOutcomes: [],
      otherActualSpendDollarsString: '0.00',
      snapshot: { snapshotVersion: 1, processedEvents: [], batches: inv.map((b) => ({ ...b })) },
      profile: profile({ budgetPeriod: 'weekly', dietaryConstraints: [] }),
      candidateRecipes: recs,
      priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] },
      events: [],
      referenceDate: advancedRef,
    })
    assert.equal(r.proposedPlan.feasible, false)
    assert.equal(r.proposedPlan.warnings.some((w) => w.includes('exceeds')), true)
  })

  it('DOCUMENTED CALLER CONTRACT: a slot past the ORIGINAL period end is accepted when within 7 days of the ADVANCED reference date', () => {
    // Original weekly period runs from 2027-01-10 (REF) and ends 2027-01-16.
    // Advance the reference date to 2027-01-13 and introduce a slot on 2027-01-19:
    // that date is PAST the original period end, but only 6 days from the new
    // reference date, so the engine's horizon check (measured from the current
    // reference date) ACCEPTS it. The engine therefore does NOT enforce a fixed
    // ORIGINAL period boundary across a reference-date advance; the caller must
    // enforce fixed period boundaries before database integration. This test
    // documents the actual behavior and does not claim internal enforcement.
    const advancedRef = '2027-01-13'
    const slots: OptimizerSlot[] = [
      { slotId: 'in-period', date: '2027-01-14', servings: 1 },
      { slotId: 'past-original-end', date: '2027-01-19', servings: 1 }, // > 2027-01-16, <= ref+7
    ]
    const prev = { planVersion: 1, slots, assignments: slots.map((s) => ({ slotId: s.slotId, recipeId: null })) }
    const r = replan({
      previousPlan: prev,
      completedOutcomes: [],
      otherActualSpendDollarsString: '0.00',
      snapshot: { snapshotVersion: 1, processedEvents: [], batches: inv.map((b) => ({ ...b })) },
      profile: profile({ budgetPeriod: 'weekly', dietaryConstraints: [] }),
      candidateRecipes: recs,
      priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] },
      events: [],
      referenceDate: advancedRef,
    })
    // Actual behavior: accepted (no period-exceeded rejection), both slots considered.
    assert.equal(r.proposedPlan.feasible, true)
    assert.equal(r.proposedPlan.warnings.some((w) => w.includes('exceeds')), false)
    assert.deepEqual(
      r.proposedPlan.slotDecisions.map((d) => String(d.slotId)).sort(),
      ['in-period', 'past-original-end'],
    )
  })

  it('surfaces the authoritative-state caller contract for continuity', () => {
    const r = replan({
      previousPlan: { planVersion: 1, slots: weekSlots(), assignments: weekSlots().map((s) => ({ slotId: s.slotId, recipeId: null })) },
      completedOutcomes: [], otherActualSpendDollarsString: '0.00', snapshot: snapshot(), profile: profile(),
      candidateRecipes: recipes(), priceBook: { entries: [] }, events: [], referenceDate: REF,
    })
    // The caller MUST persist and carry these forward; verify they are present
    // and that snapshotVersion advances (caller-contract limitation: the engine
    // does not persist them itself).
    assert.equal(r.authoritativeState.snapshotVersion, 2)
    assert.ok(Array.isArray(r.authoritativeState.nextProcessedEvents))
    assert.ok('lastBudgetChangeAt' in r.authoritativeState)
    assert.ok('lastDietaryChangeAt' in r.authoritativeState)
    assert.ok(Array.isArray(r.authoritativeState.skippedSlotIds))
  })
})

// ---------------------------------------------------------------------------
// S8: optimizer search quality under tight caps (HONEST FAILURE DOCUMENTATION)
// ---------------------------------------------------------------------------
describe('S8: search quality under tight evaluation caps', () => {
  const inv: ConfirmedInventoryBatch[] = [{ itemId: 'rice', ingredientName: 'rice', quantity: 5, unit: 'kg', expiresOn: '2027-02-01', urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 20 } }]
  const recs: CandidateRecipe[] = [
    { recipeId: 'a', title: 'A', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
    { recipeId: 'b', title: 'B', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
  ]
  const twoSlots: OptimizerSlot[] = [{ slotId: 's1', date: REF, servings: 1 }, { slotId: 's2', date: '2027-01-11', servings: 1 }]
  const mk = (cap: number): OptimizerInput => ({ profile: profile({ dietaryConstraints: [] }), slots: twoSlots, candidateRecipes: recs, inventory: inv, priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 1 }] }, referenceDate: REF, nodeCap: cap })

  it('uncapped: fills both feasible slots', () => {
    const r = optimizeMealPlan({ ...mk(50000) })
    assert.equal(r.slotDecisions.filter((d) => d.chosenRecipeId !== null).length, 2)
    assert.equal(r.optimalWithinBounds, true)
  })

  it('reports cap exhaustion honestly (never claims optimality when capped)', () => {
    for (const cap of [1, 2, 3]) {
      const r = optimizeMealPlan(mk(cap))
      assert.equal(r.optimalWithinBounds, false)
      assert.ok(r.nodesEvaluated <= cap)
      assert.equal(r.feasible, true) // always a feasible fallback (possibly empty)
    }
  })

  it('CORRECTED (Phase 3.5.3): a tight cap retains a feasible evaluated meal instead of returning empty', () => {
    // Previously, cap=2 returned an empty plan because only COMPLETE leaves were
    // scored and none was reached within the allowance. The incumbent is now
    // updated from each feasible evaluated choice, so a reachable feasible partial
    // assignment (one slot filled) is preserved rather than discarded.
    for (const cap of [1, 2, 3]) {
      const r = optimizeMealPlan(mk(cap))
      const filled = r.slotDecisions.filter((d) => d.chosenRecipeId !== null).length
      assert.ok(filled >= 1, `cap=${cap} should retain at least one feasible meal, got ${filled}`)
      assert.equal(r.optimalWithinBounds, false) // still honest: truncated, not optimal
      assert.equal(r.feasible, true)
      assert.ok(r.nodesEvaluated <= cap) // never exceeds the shared cap
    }
    // Uncapped still reaches the full two-slot assignment and reports optimality.
    const full = optimizeMealPlan(mk(50000))
    assert.equal(full.slotDecisions.filter((d) => d.chosenRecipeId !== null).length, 2)
    assert.equal(full.optimalWithinBounds, true)
  })
})

// ---------------------------------------------------------------------------
// S9: independent brute-force oracle with distinguishing cases
// ---------------------------------------------------------------------------
type OracleResult = { filledIds: Array<string | null>; spendCents: number; urgencyUtil: number }

// Independent enumerator for a single mass ingredient ('rice', in grams).
// Mirrors the lexicographic objective WITHOUT reusing optimizer internals.
function oracle(input: OptimizerInput): OracleResult {
  const slots = [...input.slots].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.slotId) < String(b.slotId) ? -1 : 1))
  const recs = input.candidateRecipes
  const budgetCents = Math.round(input.profile.budgetAmount * 100)
  const stockG = input.inventory.reduce((s, b) => s + (b.unit === 'kg' ? b.quantity * 1000 : b.unit === 'g' ? b.quantity : 0), 0)
  const score = input.inventory[0]?.urgency.score ?? 0
  const priceEntry = input.priceBook.entries.find((e) => e.ingredientKey === 'rice')
  const centsPerG = priceEntry ? (priceEntry.unit === 'kg' ? priceEntry.pricePerUnitDollars * 100 / 1000 : priceEntry.pricePerUnitDollars * 100) : null
  const hint = (input.stabilityHint ?? {}) as Record<string, string | number>

  type Assign = Array<string | null>
  let all: Assign[] = [[]]
  for (let i = 0; i < slots.length; i += 1) {
    const next: Assign[] = []
    for (const a of all) { next.push([...a, null]); for (const r of recs) next.push([...a, String(r.recipeId)]) }
    all = next
  }
  let best: { filled: number; urgency: number; spend: number; retained: number; seq: string; ids: Assign } | null = null
  for (const assign of all) {
    let remaining = stockG
    let spend = 0
    let filled = 0
    let urgency = 0
    let retained = 0
    let feasible = true
    for (let i = 0; i < slots.length; i += 1) {
      const rid = assign[i]
      if (rid === null) continue
      const rec = recs.find((r) => String(r.recipeId) === rid)!
      const needG = rec.ingredients.reduce((s, ing) => s + (ing.unit === 'kg' ? ing.quantity * 1000 : ing.unit === 'g' ? ing.quantity : 0), 0) * (slots[i].servings ?? input.profile.householdSize)
      const fromStock = Math.min(remaining, needG)
      remaining -= fromStock
      const buyG = needG - fromStock
      if (buyG > 1e-9) {
        if (centsPerG === null) { feasible = false; break } // unpriced purchase -> not a feasible primary fill
        const cost = Math.ceil(buyG * centsPerG)
        if (spend + cost > budgetCents) { feasible = false; break }
        spend += cost
      }
      filled += 1
      urgency += (fromStock / (stockG || 1)) * score
      if (hint[String(slots[i].slotId)] !== undefined && String(hint[String(slots[i].slotId)]) === rid) retained += 1
    }
    if (!feasible) continue
    const seq = assign.map((x) => x ?? '-').join(',')
    const cand = { filled, urgency, spend, retained, seq, ids: assign }
    if (best === null || cand.filled > best.filled || (cand.filled === best.filled && (cand.urgency > best.urgency || (cand.urgency === best.urgency && (cand.spend < best.spend || (cand.spend === best.spend && (cand.retained > best.retained || (cand.retained === best.retained && cand.seq < best.seq)))))))) {
      best = cand
    }
  }
  const b = best!
  return { filledIds: b.ids, spendCents: b.spend, urgencyUtil: b.urgency }
}

describe('S9: independent oracle distinguishes urgency, spend, retention, and tie-breaking', () => {
  const invHi: ConfirmedInventoryBatch[] = [{ itemId: 'rice', ingredientName: 'rice', quantity: 1, unit: 'kg', expiresOn: '2027-02-01', urgency: { score: 90, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 3 } }]
  const pb = { entries: [{ ingredientKey: 'rice', unit: 'kg' as const, pricePerUnitDollars: 2 }] }

  it('URGENCY: prefers consuming scarce high-urgency stock over buying (coverage equal)', () => {
    // One slot needs 0.5 kg; 1 kg in stock. Two recipes differ in how much rice
    // they draw, so urgency utilization differs; higher-utilization wins.
    const recs: CandidateRecipe[] = [
      { recipeId: 'small', title: 'small', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
      { recipeId: 'big', title: 'big', ingredients: [{ name: 'rice', quantity: 0.5, unit: 'kg' }] },
    ]
    const input: OptimizerInput = { profile: profile({ dietaryConstraints: [], budgetAmount: 50 }), slots: [{ slotId: 's', date: REF, servings: 1 }], candidateRecipes: recs, inventory: invHi, priceBook: pb, referenceDate: REF }
    const o = oracle(input)
    const r = optimizeMealPlan(input)
    // Oracle prefers 'big' (more urgency utilization, same coverage, same zero spend).
    assert.equal(o.filledIds[0], 'big')
    assert.equal(String(r.slotDecisions.find((d) => String(d.slotId) === 's')?.chosenRecipeId), String(o.filledIds[0]))
  })

  it('SPEND: at equal coverage and urgency, prefers the cheaper purchase', () => {
    // Empty stock forces buying; two recipes with different rice needs => different cost.
    const emptyStock: ConfirmedInventoryBatch[] = [{ itemId: 'rice', ingredientName: 'rice', quantity: 0, unit: 'kg', expiresOn: '2027-02-01', urgency: { score: 0, eligible: false, requiresConfirmation: false, expired: false, daysLeft: 20 } }]
    const recs: CandidateRecipe[] = [
      { recipeId: 'cheap', title: 'cheap', ingredients: [{ name: 'rice', quantity: 0.1, unit: 'kg' }] },
      { recipeId: 'pricey', title: 'pricey', ingredients: [{ name: 'rice', quantity: 0.4, unit: 'kg' }] },
    ]
    const input: OptimizerInput = { profile: profile({ dietaryConstraints: [], budgetAmount: 50 }), slots: [{ slotId: 's', date: REF, servings: 1 }], candidateRecipes: recs, inventory: emptyStock, priceBook: pb, referenceDate: REF }
    const o = oracle(input)
    const r = optimizeMealPlan(input)
    assert.equal(o.filledIds[0], 'cheap')
    assert.equal(String(r.slotDecisions.find((d) => String(d.slotId) === 's')?.chosenRecipeId), 'cheap')
  })

  it('RETENTION: at a genuine tie, keeps the hinted recipe (stabilityApplied true)', () => {
    const recs: CandidateRecipe[] = [
      { recipeId: 'a', title: 'A', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
      { recipeId: 'b', title: 'B', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
    ]
    const input: OptimizerInput = { profile: profile({ dietaryConstraints: [], budgetAmount: 50 }), slots: [{ slotId: 's', date: REF, servings: 1 }], candidateRecipes: recs, inventory: invHi, priceBook: pb, referenceDate: REF, stabilityHint: { s: 'b' } }
    const o = oracle(input)
    const r = optimizeMealPlan(input)
    assert.equal(o.filledIds[0], 'b') // oracle's retention tie-break prefers hinted 'b'
    assert.equal(String(r.slotDecisions.find((d) => String(d.slotId) === 's')?.chosenRecipeId), 'b')
    assert.equal(r.stabilityApplied, true)
  })

  it('TIE-BREAK: with no hint and equal everything, both pick the lexicographically smaller id', () => {
    const recs: CandidateRecipe[] = [
      { recipeId: 'b', title: 'B', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
      { recipeId: 'a', title: 'A', ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
    ]
    const input: OptimizerInput = { profile: profile({ dietaryConstraints: [], budgetAmount: 50 }), slots: [{ slotId: 's', date: REF, servings: 1 }], candidateRecipes: recs, inventory: invHi, priceBook: pb, referenceDate: REF }
    const o = oracle(input)
    const r = optimizeMealPlan(input)
    assert.equal(o.filledIds[0], 'a')
    assert.equal(String(r.slotDecisions.find((d) => String(d.slotId) === 's')?.chosenRecipeId), 'a')
    assert.equal(r.stabilityApplied, false)
  })
})

// ---------------------------------------------------------------------------
// S10: expired inventory and incomplete-explanation honesty
// ---------------------------------------------------------------------------
describe('S10: evidence-based explanations and capped-search honesty', () => {
  const invDairy: ConfirmedInventoryBatch[] = [{ itemId: 'rice', ingredientName: 'rice', quantity: 2, unit: 'kg', expiresOn: '2027-02-01', urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 20 } }]
  const recs: CandidateRecipe[] = [
    { recipeId: 'meat', title: 'Meat', conflictsWith: ['vegetarian'], ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
    { recipeId: 'veg', title: 'Veg', compatibleWith: ['vegetarian'], ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
  ]
  it('attributes a dietary replacement to a verified pinned evaluation', () => {
    const prev = { planVersion: 1, slots: [{ slotId: 'd1', date: '2027-01-05', servings: 1 }, { slotId: 'd2', date: '2027-01-12', servings: 1 }], assignments: [{ slotId: 'd1', recipeId: 'meat' }, { slotId: 'd2', recipeId: 'meat' }] }
    const r = replan({
      previousPlan: prev, completedOutcomes: [{ slotId: 'd1', actualSpendDollarsString: '0.00' }], otherActualSpendDollarsString: '0.00',
      snapshot: { snapshotVersion: 1, processedEvents: [], batches: invDairy }, profile: profile({ dietaryConstraints: ['vegetarian'] }),
      candidateRecipes: recs, priceBook: { entries: [{ ingredientKey: 'rice', unit: 'kg', pricePerUnitDollars: 2 }] }, events: [], referenceDate: '2027-01-10',
    })
    const d = r.diffs.find((x) => String(x.slotId) === 'd2')
    assert.equal(d?.change, 'replaced')
    assert.equal(d?.evidenceSource, 'pinnedEvaluation')
    assert.equal(d?.reasons.some((x) => x.includes('dietary')), true)
  })
  it('marks explanations incomplete and makes no unsupported claims under a capped search', () => {
    const prev = { planVersion: 1, slots: [{ slotId: 'd1', date: '2027-01-05', servings: 1 }, { slotId: 'd2', date: '2027-01-12', servings: 1 }], assignments: [{ slotId: 'd1', recipeId: 'veg' }, { slotId: 'd2', recipeId: 'veg' }] }
    const r = replan({
      previousPlan: prev, completedOutcomes: [{ slotId: 'd1', actualSpendDollarsString: '0.00' }], otherActualSpendDollarsString: '0.00',
      snapshot: { snapshotVersion: 1, processedEvents: [], batches: [{ itemId: 'rice', ingredientName: 'rice', quantity: 0.05, unit: 'kg', expiresOn: '2027-02-01', urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 20 } }] },
      profile: profile({ dietaryConstraints: [] }), candidateRecipes: [
        { recipeId: 'veg', title: 'Veg', ingredients: [{ name: 'rice', quantity: 5, unit: 'kg' }] },
        { recipeId: 'alt', title: 'Alt', ingredients: [{ name: 'rice', quantity: 0.01, unit: 'kg' }] },
      ], priceBook: { entries: [] }, events: [], referenceDate: '2027-01-10', nodeCap: 1,
    })
    const d = r.diffs.find((x) => String(x.slotId) === 'd2')
    if (d && (d.change === 'replaced' || d.change === 'removed')) {
      assert.equal(d.incompleteDueToSearchCap, true)
      assert.equal(d.reasons.some((x) => x.includes('beyond the remaining budget')), false)
      assert.equal(d.reasons.some((x) => x.includes('scored higher')), false)
    }
    assert.equal(r.proposedPlan.optimalWithinBounds, false)
  })
})
