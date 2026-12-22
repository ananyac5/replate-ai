// Phase 4.4.2 Data-API functional tests, run as real signed-in synthetic users
// (RLS applies). No admin SQL login is used for functional assertions.
import { createClient } from '@aws-amplifygen3/backend-client-js'

const URL = 'http://localhost:3001'
const KEY = 'hpk_v1.local'
const A = { email: 'p442a@test.local', password: 'Test-Pass-442a!' }
const B = { email: 'p442b@test.local', password: 'Test-Pass-442b!' }

let pass = 0, fail = 0
function ok(name, cond, extra = '') { if (cond) { pass++; console.log('  PASS', name) } else { fail++; console.log('  FAIL', name, extra) } }
function isErr(res) { return res && res.error != null }
// Local stack surfaces RAISE as 200 with a P0001 body OR as res.error; treat either as rejection.
function rejected(res) { return isErr(res) }

async function signIn(creds) {
  const c = createClient(URL, KEY)
  const si = await c.auth.signIn.email({ email: creds.email, password: creds.password })
  if (si.error) throw new Error('sign-in failed: ' + JSON.stringify(si.error))
  const sess = await c.auth.getSession()
  return { c, uid: sess.data.session.user.id }
}

const ca = await signIn(A)
const cb = await signIn(B)
console.log('Signed in A =', ca.uid, ' B =', cb.uid)

// ---- fixtures: a recipe + a draft (status='stale') meal plan for user A ----
async function makeRecipe(c, title) {
  const r = await c.from('recipes').insert({
    title, ingredients: [{ name: 'carrot', quantity: '100', unit: 'g' }],
    cost_per_serving: '2.50', prep_minutes: 10,
  }).select('id').single()
  if (r.error) throw new Error('recipe insert: ' + JSON.stringify(r.error))
  return r.data.id
}
async function makePlan(c, version, status, budget) {
  const r = await c.from('meal_plans').insert({
    version, status, budget_cap: budget,
  }).select('id,version,status').single()
  if (r.error) throw new Error('plan insert: ' + JSON.stringify(r.error))
  return r.data
}

const recipeA = await makeRecipe(ca.c, 'A carrot soup')
const recipeB = await makeRecipe(cb.c, 'B carrot soup')

// ============================================================
console.log('\n[1] confirm_plan: happy path (draft -> active, entries written)')
const draft1 = await makePlan(ca.c, 1, 'stale', '50.00')
const conf1 = await ca.c.rpc('confirm_plan', {
  p_plan_id: draft1.id, p_expected_version: 1,
  p_entries: [{ plan_date: '2027-01-05', recipe_id: recipeA, urgency_score: '1.250', projected_savings: '3.00' }],
})
ok('confirm returns success', !isErr(conf1), JSON.stringify(conf1.error))
const activeCheck = await ca.c.from('meal_plans').select('status').eq('id', draft1.id).single()
ok('plan is now active', activeCheck.data?.status === 'active')
const entriesCheck = await ca.c.from('plan_entries').select('id').eq('plan_id', draft1.id)
ok('exactly one entry written', entriesCheck.data?.length === 1, 'got ' + entriesCheck.data?.length)

// ============================================================
console.log('\n[2] confirm_plan: duplicate confirmation rejected')
const dup = await ca.c.rpc('confirm_plan', {
  p_plan_id: draft1.id, p_expected_version: 1,
  p_entries: [{ plan_date: '2027-01-05', recipe_id: recipeA, urgency_score: '1.000' }],
})
ok('re-confirming an active plan is rejected', rejected(dup), JSON.stringify(dup))

// ============================================================
console.log('\n[3] confirm_plan: stale-version rejected')
const draft2 = await makePlan(ca.c, 2, 'stale', '60.00')
const stale = await ca.c.rpc('confirm_plan', {
  p_plan_id: draft2.id, p_expected_version: 1, // wrong: actual version is 2
  p_entries: [{ plan_date: '2027-01-06', recipe_id: recipeA, urgency_score: '1.000' }],
})
ok('stale expected_version is rejected', rejected(stale), JSON.stringify(stale))
const draft2Still = await ca.c.from('meal_plans').select('status').eq('id', draft2.id).single()
ok('rejected draft stays non-active', draft2Still.data?.status === 'stale', draft2Still.data?.status)

// ============================================================
console.log('\n[4] confirm_plan: transaction rollback on bad entry -> no partial state')
// draft2 (version 2) with one valid + one INVALID entry (foreign recipe B).
// The loop must fail on the foreign recipe and roll back EVERYTHING: the status
// promotion, the prior-active archive, and any entries already inserted.
const activeBefore = await ca.c.from('meal_plans').select('id').eq('status', 'active').single()
const rollback = await ca.c.rpc('confirm_plan', {
  p_plan_id: draft2.id, p_expected_version: 2,
  p_entries: [
    { plan_date: '2027-01-06', recipe_id: recipeA, urgency_score: '1.000' },
    { plan_date: '2027-01-07', recipe_id: recipeB, urgency_score: '1.000' }, // B's recipe: FK violation
  ],
})
ok('confirm with foreign recipe is rejected', rejected(rollback), JSON.stringify(rollback))
const draft2After = await ca.c.from('meal_plans').select('status').eq('id', draft2.id).single()
ok('ROLLBACK: target stays non-active', draft2After.data?.status === 'stale', draft2After.data?.status)
const draft2Entries = await ca.c.from('plan_entries').select('id').eq('plan_id', draft2.id)
ok('ROLLBACK: no entries persisted for target', draft2Entries.data?.length === 0, 'got ' + draft2Entries.data?.length)
const activeAfter = await ca.c.from('meal_plans').select('id').eq('status', 'active').single()
ok('ROLLBACK: original active plan untouched', activeAfter.data?.id === activeBefore.data?.id)

// ============================================================
console.log('\n[5] confirm_plan: prior active is archived when a new draft is confirmed')
const draft3 = await makePlan(ca.c, 3, 'stale', '70.00')
const conf3 = await ca.c.rpc('confirm_plan', {
  p_plan_id: draft3.id, p_expected_version: 3,
  p_entries: [{ plan_date: '2027-01-08', recipe_id: recipeA, urgency_score: '2.000' }],
})
ok('confirm draft3 succeeds', !isErr(conf3), JSON.stringify(conf3.error))
const oldActive = await ca.c.from('meal_plans').select('status').eq('id', draft1.id).single()
ok('previously-active plan is now archived', oldActive.data?.status === 'archived', oldActive.data?.status)
const activeNow = await ca.c.from('meal_plans').select('id').eq('status', 'active')
ok('exactly one active plan remains', activeNow.data?.length === 1, 'got ' + activeNow.data?.length)

// ============================================================
console.log('\n[6] confirm_plan: cannot confirm another user\'s plan')
const foreign = await cb.c.rpc('confirm_plan', {
  p_plan_id: draft3.id, p_expected_version: 3, // draft3 belongs to A
  p_entries: [{ plan_date: '2027-01-09', recipe_id: recipeB, urgency_score: '1.000' }],
})
ok('B confirming A\'s plan is rejected', rejected(foreign), JSON.stringify(foreign))

// ============================================================
console.log('\n[7] grocery_spend: direct INSERT is refused (RPC is the only write path)')
const directInsert = await ca.c.from('grocery_spend').insert({
  amount: '10.00', budget_period: 'weekly', period_anchor: '2027-01-04',
})
ok('direct INSERT into grocery_spend fails (42501)', isErr(directInsert), JSON.stringify(directInsert.error))

// ============================================================
console.log('\n[8] record_grocery_spend: records measured spend with fixed period anchor')
const spend1 = await ca.c.rpc('record_grocery_spend', {
  p_amount: '42.75', p_budget_period: 'weekly', p_period_anchor: '2027-01-04',
  p_external_ref: 'receipt-001', p_note: 'weekly shop',
})
ok('spend records', !isErr(spend1), JSON.stringify(spend1.error))
const spendRows = await ca.c.from('grocery_spend').select('amount,period_anchor,budget_period').eq('external_ref', 'receipt-001')
ok('spend row readable with anchor persisted', spendRows.data?.length === 1 && spendRows.data[0].period_anchor === '2027-01-04', JSON.stringify(spendRows.data))

// ============================================================
console.log('\n[9] record_grocery_spend: idempotency - duplicate external_ref never double-counts')
const spend1dup = await ca.c.rpc('record_grocery_spend', {
  p_amount: '42.75', p_budget_period: 'weekly', p_period_anchor: '2027-01-04',
  p_external_ref: 'receipt-001', p_note: 'retry of same receipt',
})
ok('duplicate call succeeds (idempotent, not error)', !isErr(spend1dup), JSON.stringify(spend1dup.error))
const countAfterDup = await ca.c.from('grocery_spend').select('id').eq('external_ref', 'receipt-001')
ok('still exactly one row (no double-count)', countAfterDup.data?.length === 1, 'got ' + countAfterDup.data?.length)
const total = await ca.c.from('grocery_spend').select('amount')
const sum = (total.data ?? []).reduce((s, r) => s + Number(r.amount), 0)
ok('total spend reflects a single 42.75', Math.abs(sum - 42.75) < 1e-9, 'sum=' + sum)

// ============================================================
console.log('\n[10] grocery_spend: cross-user isolation')
const bSpend = await cb.c.rpc('record_grocery_spend', {
  p_amount: '5.00', p_budget_period: 'monthly', p_period_anchor: '2027-01-01',
  p_external_ref: null, p_note: 'B shop',
})
ok('B records own spend', !isErr(bSpend), JSON.stringify(bSpend.error))
const aSeesOnlyOwn = await ca.c.from('grocery_spend').select('amount')
ok('A cannot see B\'s spend rows', (aSeesOnlyOwn.data ?? []).every(r => Number(r.amount) === 42.75), JSON.stringify(aSeesOnlyOwn.data))

// ============================================================
console.log('\n[11] record_grocery_spend: validation guards')
const neg = await ca.c.rpc('record_grocery_spend', { p_amount: '-1.00', p_budget_period: 'weekly', p_period_anchor: '2027-01-04', p_external_ref: null, p_note: null })
ok('negative amount rejected', rejected(neg))
const badPeriod = await ca.c.rpc('record_grocery_spend', { p_amount: '1.00', p_budget_period: 'daily', p_period_anchor: '2027-01-04', p_external_ref: null, p_note: null })
ok('invalid budget_period rejected', rejected(badPeriod))
const badScale = await ca.c.rpc('record_grocery_spend', { p_amount: '1.005', p_budget_period: 'weekly', p_period_anchor: '2027-01-04', p_external_ref: null, p_note: null })
ok('>2dp amount rejected', rejected(badScale))

// ============================================================
console.log('\n[12] replan_state: upsert, fingerprint/version persistence')
const rsPayload = {
  plan_id: draft3.id, snapshot_version: 7,
  current_inventory: [{ batchId: 'b1', ingredientKey: 'carrot', quantity: 3, unit: 'piece' }],
  profile_state: { budgetDollars: 70, householdSize: 2 },
  skipped_slot_ids: ['slot-2', 'slot-5'],
  processed_events: [{ eventId: 'ev-10', fingerprint: 'fp-abc' }, { eventId: 'ev-11', fingerprint: 'fp-def' }],
  last_budget_change_at: '2027-01-03T12:00:00Z', last_budget_event_id: 'ev-10',
  last_dietary_change_at: null, last_dietary_event_id: null,
}
const rsIns = await ca.c.from('replan_state').insert(rsPayload).select('id').single()
ok('replan_state insert', !isErr(rsIns), JSON.stringify(rsIns.error))
const rsRead = await ca.c.from('replan_state').select('*').single()
ok('snapshot_version persisted', rsRead.data?.snapshot_version === 7)
ok('processed-event fingerprints + ids persisted',
   JSON.stringify(rsRead.data?.processed_events) === JSON.stringify(rsPayload.processed_events), JSON.stringify(rsRead.data?.processed_events))
ok('skipped slots persisted', JSON.stringify(rsRead.data?.skipped_slot_ids) === JSON.stringify(['slot-2', 'slot-5']))
ok('last-change ordering persisted', rsRead.data?.last_budget_event_id === 'ev-10')

// second insert for same owner must violate the one-per-owner unique index
const rsDup = await ca.c.from('replan_state').insert(rsPayload)
ok('second replan_state row for same owner rejected (one-per-owner)', isErr(rsDup), JSON.stringify(rsDup.error))

// ============================================================
console.log('\n[13] replan_state: cross-user isolation')
const bReadsA = await cb.c.from('replan_state').select('*')
ok('B sees no replan_state of A', (bReadsA.data ?? []).length === 0, 'got ' + bReadsA.data?.length)
const bUpdatesA = await cb.c.from('replan_state').update({ snapshot_version: 999 }).eq('id', rsIns.data.id).select('id')
ok('B cannot update A\'s replan_state', (bUpdatesA.data ?? []).length === 0, JSON.stringify(bUpdatesA))
const aStillSeven = await ca.c.from('replan_state').select('snapshot_version').single()
ok('A\'s snapshot_version unchanged by B', aStillSeven.data?.snapshot_version === 7)

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`)
process.exit(fail === 0 ? 0 : 1)
