// Service-layer integration tests against the local Amplify stack. Each service
// takes an AppContext { userId, db }; here db is a real user-scoped client built
// from a signed-in JWT via webTokenProvider — the SAME construction context.ts
// uses, so RLS applies as the signed-in user. The leaf services do not import
// 'server-only' or next/headers, so they load under plain Node.
//
// This file is .mjs and imports the services' .ts modules through Node's
// type-stripping (Node 22.12+). Run from the repo root.
import { createClient } from '@aws-amplifygen3/backend-client-js'

import { getProfile, upsertProfile } from '../../src/lib/app/profile.ts'
import {
  listInventory, createInventoryItem, updateInventoryMetadata, getInventoryItem,
} from '../../src/lib/app/inventory.ts'
import { recordConsumption } from '../../src/lib/app/consumption.ts'
import { recordGrocerySpend, actualSpendForWindow } from '../../src/lib/app/spend.ts'
import {
  generatePlanProposal, confirmPlan, getAuthoritativeState, persistAuthoritativeState,
} from '../../src/lib/app/planning.ts'

const URL = 'http://localhost:3001', KEY = 'hpk_v1.local'
const A = { email: 'p443a@test.local', password: 'Test-Pass-443a!' }
const B = { email: 'p443b@test.local', password: 'Test-Pass-443b!' }

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  PASS', n) } else { fail++; console.log('  FAIL', n, x) } }

// Build an AppContext the way context.ts does, from a real session JWT.
async function contextFor(creds) {
  const signin = createClient(URL, KEY)
  const si = await signin.auth.signIn.email(creds)
  if (si.error) throw new Error('sign-in: ' + JSON.stringify(si.error))
  const sess = await signin.auth.getSession()
  const token = sess.data.session.access_token
  const userId = sess.data.session.user.id
  const db = createClient(URL, KEY, { webTokenProvider: () => token })
  return { userId, db }
}

const ctxA = await contextFor(A)
const ctxB = await contextFor(B)
console.log('A =', ctxA.userId, ' B =', ctxB.userId)

// ============================================================
console.log('\n[1] profile: validation rejects bad input before any write')
const badProfile = await upsertProfile(ctxA, { budgetAmount: -5, budgetPeriod: 'daily', householdSize: 0, dietaryConstraints: 'x' })
ok('bad profile rejected with validation error', !badProfile.ok && badProfile.error.code === 'validation', JSON.stringify(badProfile))
ok('validation reports field errors', !badProfile.ok && !!badProfile.error.fields?.budgetPeriod)

console.log('\n[2] profile: upsert then retrieve; second upsert updates in place')
const up1 = await upsertProfile(ctxA, { budgetAmount: 50, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: ['Vegan', 'vegan'] })
ok('profile upsert ok', up1.ok, JSON.stringify(up1))
ok('dietary normalized+deduped', up1.ok && JSON.stringify(up1.data.dietaryConstraints) === JSON.stringify(['vegan']))
const got = await getProfile(ctxA)
ok('profile retrieved', got.ok && got.data?.budgetAmount === 50)
const up2 = await upsertProfile(ctxA, { budgetAmount: 70, budgetPeriod: 'monthly', householdSize: 3, dietaryConstraints: [] })
ok('second upsert updates in place', up2.ok && up2.data.budgetAmount === 70)
const onlyOne = await ctxA.db.from('profiles').select('id')
ok('still exactly one profile row', (onlyOne.data ?? []).length === 1, 'got ' + onlyOne.data?.length)

console.log('\n[3] profile: cross-user isolation')
const bProfile = await getProfile(ctxB)
ok('B sees no profile of A', bProfile.ok && bProfile.data === null)

// ============================================================
console.log('\n[4] inventory: canonical-unit validation and create')
const badItem = await createInventoryItem(ctxA, { name: '', quantity: 1.2345, unit: 'gram' })
ok('bad item rejected (validation)', !badItem.ok && badItem.error.code === 'validation')
const item = await createInventoryItem(ctxA, { name: 'carrots', quantity: 5, unit: 'piece', cost: 2, purchasedAt: '2027-01-01', expiresOn: '2027-01-20', storage: 'refrigerator', perishabilityHint: 2 })
ok('item created', item.ok, JSON.stringify(item))
const itemId = item.ok ? item.data.id : 0

console.log('\n[5] inventory: metadata update allowed; quantity/unit refused')
const meta = await updateInventoryMetadata(ctxA, itemId, { cost: 3, storage: 'pantry' })
ok('metadata update ok', meta.ok && Number(meta.data.cost) === 3 && meta.data.storage === 'pantry', JSON.stringify(meta))
const qtyAttempt = await updateInventoryMetadata(ctxA, itemId, { quantity: 99 })
ok('quantity update refused by service guard', !qtyAttempt.ok && qtyAttempt.error.code === 'validation')
const reread = await getInventoryItem(ctxA, itemId)
ok('quantity unchanged after refused update (still 5)', reread.ok && Number(reread.data.quantity) === 5)

console.log('\n[6] inventory: cross-user isolation')
const bList = await listInventory(ctxB)
ok('B sees none of A\'s inventory', bList.ok && bList.data.length === 0)

// ============================================================
console.log('\n[7] consumption: record once, deduct once; over-consume rejected')
const c1 = await recordConsumption(ctxA, { itemId, eventType: 'used', quantity: 2, unit: 'piece', value: 0.8 })
ok('consumption recorded', c1.ok && c1.data.remainingQuantity === 3, JSON.stringify(c1))
const over = await recordConsumption(ctxA, { itemId, eventType: 'used', quantity: 10, unit: 'piece' })
ok('over-consumption rejected', !over.ok, JSON.stringify(over))
const afterOver = await getInventoryItem(ctxA, itemId)
ok('quantity unchanged after rejected consume (3)', afterOver.ok && Number(afterOver.data.quantity) === 3)
const badUnit = await recordConsumption(ctxA, { itemId, eventType: 'used', quantity: 1, unit: 'gram' })
ok('non-canonical unit rejected by service (validation)', !badUnit.ok && badUnit.error.code === 'validation')

// ============================================================
console.log('\n[8] grocery spend: record, idempotency, window sum, independence from plans')
const s1 = await recordGrocerySpend(ctxA, { amount: 42.75, budgetPeriod: 'weekly', periodAnchor: '2027-01-04', externalRef: 'svc-receipt-1' })
ok('spend recorded', s1.ok && s1.data.wasDuplicate === false, JSON.stringify(s1))
const s1dup = await recordGrocerySpend(ctxA, { amount: 42.75, budgetPeriod: 'weekly', periodAnchor: '2027-01-04', externalRef: 'svc-receipt-1' })
ok('duplicate external_ref is idempotent', s1dup.ok && s1dup.data.wasDuplicate === true)
const s2 = await recordGrocerySpend(ctxA, { amount: 10.00, budgetPeriod: 'weekly', periodAnchor: '2027-01-04' })
ok('second (different) spend recorded', s2.ok)
const sumIn = await actualSpendForWindow(ctxA, '2027-01-04', 'weekly')
ok('window sum excludes the duplicate (42.75 + 10.00 = 52.75)', sumIn.ok && sumIn.data.totalDollarsString === '52.75', JSON.stringify(sumIn))
const sumOther = await actualSpendForWindow(ctxA, '2027-02-01', 'weekly')
ok('a different window sums to 0.00', sumOther.ok && sumOther.data.totalDollarsString === '0.00', JSON.stringify(sumOther))
const badSpend = await recordGrocerySpend(ctxA, { amount: 1.005, budgetPeriod: 'weekly', periodAnchor: '2027-01-04' })
ok('>2dp amount rejected by service (validation)', !badSpend.ok && badSpend.error.code === 'validation')

// ============================================================
console.log('\n[9] plan proposal is READ-ONLY (persists nothing)')
const plansBefore = await ctxA.db.from('meal_plans').select('id')
const entriesBefore = await ctxA.db.from('plan_entries').select('id')
const stateBefore = await ctxA.db.from('replan_state').select('id')
const proposal = await generatePlanProposal(ctxA, {
  slots: [{ slotId: 's1', date: '2027-01-06' }, { slotId: 's2', date: '2027-01-07' }],
  referenceDate: '2027-01-05',
})
ok('proposal generated', proposal.ok, JSON.stringify(proposal.ok ? '' : proposal.error))
ok('proposal carries projected metrics (measured kept separate)', proposal.ok && proposal.data.projected.kind === 'projected')
ok('proposal carries a basis fingerprint', proposal.ok && typeof proposal.data.basis.inputsHash === 'string')
const plansAfter = await ctxA.db.from('meal_plans').select('id')
const entriesAfter = await ctxA.db.from('plan_entries').select('id')
const stateAfter = await ctxA.db.from('replan_state').select('id')
ok('no meal_plans written by a proposal', (plansBefore.data ?? []).length === (plansAfter.data ?? []).length)
ok('no plan_entries written by a proposal', (entriesBefore.data ?? []).length === (entriesAfter.data ?? []).length)
ok('no replan_state written by a proposal', (stateBefore.data ?? []).length === (stateAfter.data ?? []).length)

// ============================================================
console.log('\n[10] confirmPlan: change detection + stale-version + atomic success')
// Need a recipe + a draft plan to confirm.
const recipe = await ctxA.db.from('recipes').insert({ title: 'Carrot dish', ingredients: [{ name: 'carrot', quantity: '100', unit: 'g' }], cost_per_serving: '2.00', prep_minutes: 5 }).select('id').single()
const recipeId = recipe.data.id
const draft = await ctxA.db.from('meal_plans').insert({ version: 1, status: 'stale', budget_cap: '70.00' }).select('id,version').single()
const draftId = draft.data.id

// Fresh basis captured now (no active plan yet, so activePlanVersion = null).
const freshProposal = await generatePlanProposal(ctxA, { slots: [{ slotId: 's1', date: '2027-01-06' }], referenceDate: '2027-01-05' })
const basis = freshProposal.data.basis

// (a) change detection: mutate inventory, then confirm with the now-stale basis.
await createInventoryItem(ctxA, { name: 'onion', quantity: 2, unit: 'piece', expiresOn: '2027-01-15', purchasedAt: '2027-01-01' })
const staleBasisConfirm = await confirmPlan(ctxA, {
  planId: draftId, expectedVersion: 1,
  entries: [{ planDate: '2027-01-06', recipeId, urgencyScore: 1.0 }],
  basis,
})
ok('confirm refused when state changed since proposal', !staleBasisConfirm.ok && staleBasisConfirm.error.cause === 'stale_basis', JSON.stringify(staleBasisConfirm))

// (b) recompute a current basis, then stale VERSION should be rejected by the RPC.
const basis2 = (await generatePlanProposal(ctxA, { slots: [{ slotId: 's1', date: '2027-01-06' }], referenceDate: '2027-01-05' })).data.basis
const staleVersion = await confirmPlan(ctxA, {
  planId: draftId, expectedVersion: 99,
  entries: [{ planDate: '2027-01-06', recipeId, urgencyScore: 1.0 }],
  basis: basis2,
})
ok('stale version rejected (conflict)', !staleVersion.ok && staleVersion.error.cause === 'stale_version', JSON.stringify(staleVersion))

// (c) correct version + current basis -> atomic success.
const good = await confirmPlan(ctxA, {
  planId: draftId, expectedVersion: 1,
  entries: [{ planDate: '2027-01-06', recipeId, urgencyScore: 1.25, projectedSavings: 3.0 }],
  basis: basis2,
})
ok('confirm succeeds with correct version + current basis', good.ok && good.data.entryCount === 1, JSON.stringify(good))
const nowActive = await ctxA.db.from('meal_plans').select('status').eq('id', draftId).single()
ok('plan is active after confirm', nowActive.data?.status === 'active')

// (d) duplicate confirmation rejected.
const dup = await confirmPlan(ctxA, {
  planId: draftId, expectedVersion: 1,
  entries: [{ planDate: '2027-01-06', recipeId, urgencyScore: 1.0 }],
  basis: (await generatePlanProposal(ctxA, { slots: [{ slotId: 's1', date: '2027-01-06' }], referenceDate: '2027-01-05' })).data.basis,
})
ok('duplicate confirmation rejected (conflict)', !dup.ok && dup.error.cause === 'duplicate', JSON.stringify(dup))

// ============================================================
console.log('\n[11] authoritative-state round-trip (fingerprints, versions, skipped, ordering)')
const none = await getAuthoritativeState(ctxA)
ok('no state initially', none.ok && none.data === null)
const state = {
  snapshotVersion: 4,
  currentInventory: [{ itemId: 1, ingredientName: 'carrot', quantity: 3, unit: 'piece', expiresOn: '2027-01-20', urgency: { score: 50, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 14 } }],
  profile: { budgetAmount: 70, budgetPeriod: 'monthly', householdSize: 3, dietaryConstraints: [] },
  skippedSlotIds: ['s2'],
  nextProcessedEvents: [{ eventId: 'ev-1', fingerprint: 'fp-1' }, { eventId: 'ev-2', fingerprint: 'fp-2' }],
  lastBudgetChangeAt: '2027-01-03T00:00:00Z',
  lastDietaryChangeAt: null,
  lastBudgetEventId: 'ev-1',
  lastDietaryEventId: null,
}
const persisted = await persistAuthoritativeState(ctxA, draftId, state)
ok('state persisted', persisted.ok, JSON.stringify(persisted))
const readBack = await getAuthoritativeState(ctxA)
ok('snapshotVersion round-trips', readBack.ok && readBack.data.snapshotVersion === 4)
ok('processed-event fingerprints round-trip', readBack.ok && JSON.stringify(readBack.data.nextProcessedEvents) === JSON.stringify(state.nextProcessedEvents))
ok('skipped slots round-trip', readBack.ok && JSON.stringify(readBack.data.skippedSlotIds) === JSON.stringify(['s2']))
ok('ordering metadata round-trips', readBack.ok && readBack.data.lastBudgetEventId === 'ev-1')
// upsert again -> still one row
const persist2 = await persistAuthoritativeState(ctxA, draftId, { ...state, snapshotVersion: 5 })
ok('re-persist updates in place', persist2.ok)
const stateRows = await ctxA.db.from('replan_state').select('id')
ok('still exactly one replan_state row', (stateRows.data ?? []).length === 1)
const readBack2 = await getAuthoritativeState(ctxA)
ok('updated snapshotVersion is 5', readBack2.ok && readBack2.data.snapshotVersion === 5)

console.log('\n[12] authoritative-state cross-user isolation')
const bState = await getAuthoritativeState(ctxB)
ok('B sees no authoritative state of A', bState.ok && bState.data === null)

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`)
process.exit(fail === 0 ? 0 : 1)
