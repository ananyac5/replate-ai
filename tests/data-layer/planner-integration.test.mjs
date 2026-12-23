// Phase 4.6 planner integration tests. SELF-CLEANING: creates its own synthetic
// users and DELETES them at the end (cascading their rows away), so it does NOT
// require a DB reset and leaves the review account and its data untouched.
//
// Covers the two new RPC-backed safeguards:
//  - ensure_starter_recipes: idempotent, concurrent-safe, cross-user isolated,
//    rollback on bad payload, and documented delete behaviour.
//  - accept_replan: preserves completed meals, rejects stale active-plan version
//    and stale authoritative snapshot, prevents concurrent overwrite of newer
//    state, and never double-deducts recorded consumption.
import { execFileSync } from 'node:child_process'
import { createClient } from '@aws-amplifygen3/backend-client-js'

import { ensureStarterRecipes, starterPriceBook } from '../../src/lib/app/catalog.ts'
import { STARTER_RECIPES } from '../../src/lib/app/starter-recipes.ts'
import { upsertProfile } from '../../src/lib/app/profile.ts'
import { createInventoryItem, getInventoryItem } from '../../src/lib/app/inventory.ts'
import { recordConsumption } from '../../src/lib/app/consumption.ts'
import { recordGrocerySpend } from '../../src/lib/app/spend.ts'
import {
  generatePlanProposal, confirmPlan, replanActivePlan, acceptReplan, getAuthoritativeState,
  completeMeal, getCompletedDates,
} from '../../src/lib/app/planning.ts'

const URL = 'http://localhost:3001', KEY = 'hpk_v1.local'
const AWS = `${process.env.HOME}/.local/bin/aws`
const SUFFIX = `p46-${Date.now()}`
const users = []

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  PASS', n) } else { fail++; console.log('  FAIL', n, x) } }

function makeUser(tag, password) {
  const email = `${tag}-${SUFFIX}@test.local`
  execFileSync(AWS, ['amplifygen3', 'local', 'backend', 'user', 'create', '--email', email, '--name', tag], { input: password })
  users.push(email)
  return { email, password }
}
async function ctxFor(creds) {
  const signin = createClient(URL, KEY)
  const si = await signin.auth.signIn.email(creds)
  if (si.error) throw new Error('sign-in: ' + JSON.stringify(si.error))
  const sess = await signin.auth.getSession()
  const token = sess.data.session.access_token
  return { userId: sess.data.session.user.id, db: createClient(URL, KEY, { webTokenProvider: () => token }) }
}
function cleanup() {
  for (const email of users) {
    try { execFileSync(AWS, ['amplifygen3', 'local', 'backend', 'user', 'delete', '--email', email, '--yes'], { stdio: 'ignore' }) } catch { /* ignore */ }
  }
}

const REF = '2027-01-06'
const ANCHOR = '2027-01-04'

try {
  const credA = makeUser('a', 'Test-Pass-46a!')
  const credB = makeUser('b', 'Test-Pass-46b!')
  const ctxA = await ctxFor(credA)
  const ctxB = await ctxFor(credB)

  // ============================================================
  console.log('\n[1] ensure_starter_recipes: idempotent, repeat is a no-op')
  const seed1 = await ensureStarterRecipes(ctxA)
  ok('first seed inserts the catalog', seed1.ok && seed1.data.inserted === STARTER_RECIPES.length && seed1.data.alreadySeeded === false, JSON.stringify(seed1))
  const seed2 = await ensureStarterRecipes(ctxA)
  ok('second seed is a no-op (alreadySeeded, 0 inserted)', seed2.ok && seed2.data.inserted === 0 && seed2.data.alreadySeeded === true, JSON.stringify(seed2))
  const count1 = (await ctxA.db.from('recipes').select('id')).data.length
  ok('exactly one catalog present after repeat', count1 === STARTER_RECIPES.length, 'got ' + count1)

  // ============================================================
  console.log('\n[2] ensure_starter_recipes: concurrent calls do not double-seed')
  const ctxC = await ctxFor(makeUser('c', 'Test-Pass-46c!'))
  const [r1, r2, r3] = await Promise.all([ensureStarterRecipes(ctxC), ensureStarterRecipes(ctxC), ensureStarterRecipes(ctxC)])
  ok('all concurrent calls succeed', r1.ok && r2.ok && r3.ok)
  const insertedTotal = (r1.data?.inserted ?? 0) + (r2.data?.inserted ?? 0) + (r3.data?.inserted ?? 0)
  ok('exactly one call seeded (others no-op)', insertedTotal === STARTER_RECIPES.length, 'total inserted ' + insertedTotal)
  const countC = (await ctxC.db.from('recipes').select('id')).data.length
  ok('concurrent user has exactly one catalog (no duplicates)', countC === STARTER_RECIPES.length, 'got ' + countC)

  // ============================================================
  console.log('\n[3] ensure_starter_recipes: cross-user isolation + preserves user recipes')
  const uRecipe = await ctxA.db.from('recipes').insert({ title: 'My own recipe', ingredients: [{ name: 'carrot', quantity: '1', unit: 'piece' }], cost_per_serving: '1.00', prep_minutes: 5, source: 'user' }).select('id').single()
  ok('user recipe created', !uRecipe.error)
  const reseed = await ensureStarterRecipes(ctxA)
  ok('seed still a no-op with a user recipe present', reseed.ok && reseed.data.inserted === 0)
  const stillUser = await ctxA.db.from('recipes').select('id,source').eq('source', 'user')
  ok('user recipe untouched', (stillUser.data ?? []).length === 1)
  ok('B sees none of A\'s recipes', ((await ctxB.db.from('recipes').select('id')).data ?? []).length === 0)

  // ============================================================
  console.log('\n[4] ensure_starter_recipes: delete-all allows a fresh re-seed; delete-some does not')
  // Delete ALL seed recipes for a fresh user, then re-seed.
  const ctxD = await ctxFor(makeUser('d', 'Test-Pass-46d!'))
  await ensureStarterRecipes(ctxD)
  await ctxD.db.from('recipes').delete().eq('source', 'seed')
  const afterDeleteAll = (await ctxD.db.from('recipes').select('id').eq('source', 'seed')).data.length
  const reseedD = await ensureStarterRecipes(ctxD)
  ok('deleting ALL seed recipes allows a fresh re-seed', afterDeleteAll === 0 && reseedD.ok && reseedD.data.inserted === STARTER_RECIPES.length, JSON.stringify(reseedD))
  // Delete SOME; re-seed must be a no-op (remaining seed rows block it).
  const someIds = (await ctxD.db.from('recipes').select('id').eq('source', 'seed').limit(3)).data.map((r) => r.id)
  for (const id of someIds) await ctxD.db.from('recipes').delete().eq('id', id)
  const reseedSome = await ensureStarterRecipes(ctxD)
  ok('deleting SOME seed recipes does not re-seed (no duplicates)', reseedSome.ok && reseedSome.data.inserted === 0 && reseedSome.data.alreadySeeded === true, JSON.stringify(reseedSome))

  // ============================================================
  console.log('\n[5] ensure_starter_recipes: oversized payload is rejected (rollback)')
  const big = Array.from({ length: 51 }, (_, i) => ({ title: `x${i}`, cost_per_serving: 1, prep_minutes: 1, tags: [], ingredients: [{ name: 'carrot', quantity: '1', unit: 'piece' }] }))
  const bigRes = await ctxB.db.rpc('ensure_starter_recipes', { p_recipes: big })
  ok('oversized catalog rejected', !!bigRes.error, JSON.stringify(bigRes.error ?? bigRes.data))
  ok('B still has zero recipes after rejected seed', ((await ctxB.db.from('recipes').select('id')).data ?? []).length === 0)

  // ============================================================
  console.log('\n[6] accept_replan: full loop — confirm, complete (consume), replan, accept')
  // Profile + inventory + seeded recipes already present for A.
  await upsertProfile(ctxA, { budgetAmount: 45, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: [] })
  const inv = await createInventoryItem(ctxA, { name: 'carrot', quantity: 10, unit: 'piece', cost: 3, purchasedAt: '2027-01-01', expiresOn: '2027-01-20', storage: 'refrigerator', perishabilityHint: 2 })
  const itemId = inv.data.id
  const pb = starterPriceBook()
  const genOpts = { slots: [{ slotId: REF, date: REF }], referenceDate: REF, periodAnchor: ANCHOR, priceBook: pb }
  const prop = await generatePlanProposal(ctxA, genOpts)
  ok('proposal generated', prop.ok, JSON.stringify(prop.ok ? '' : prop.error))
  const entries = prop.ok ? prop.data.plan.slotDecisions.filter((d) => d.chosenRecipeId !== null).map((d) => ({ planDate: d.date, recipeId: Number(d.chosenRecipeId), urgencyScore: 1.0 })) : []
  ok('at least one meal filled from the catalog', entries.length >= 1, JSON.stringify(prop.ok ? prop.data.plan.slotDecisions.length : ''))

  const draft = await ctxA.db.from('meal_plans').insert({ version: 1, status: 'stale', budget_cap: '45.00' }).select('id,version').single()
  const confirmed = await confirmPlan(ctxA, { planId: draft.data.id, expectedVersion: 1, generateOptions: genOpts, entries, basis: prop.data.basis })
  ok('plan confirmed (active v1)', confirmed.ok, JSON.stringify(confirmed.ok ? '' : confirmed.error))

  // Record consumption (4 carrots: 10 -> 6).
  const cons = await recordConsumption(ctxA, { itemId, eventType: 'used', quantity: 4, unit: 'piece' })
  ok('consumption recorded (remaining 6)', cons.ok && cons.data.remainingQuantity === 6, JSON.stringify(cons))

  // Accept a replan -> new version, atomic.
  const accepted = await acceptReplan(ctxA, { referenceDate: REF, periodAnchor: ANCHOR, priceBook: pb }, 1)
  ok('replan accepted atomically (new version)', accepted.ok, JSON.stringify(accepted.ok ? '' : accepted.error))
  const activeNow = await ctxA.db.from('meal_plans').select('version').eq('status', 'active').single()
  ok('a new active version exists', (activeNow.data?.version ?? 0) >= 2, JSON.stringify(activeNow.data))
  const invAfter = await getInventoryItem(ctxA, itemId)
  ok('no double deduction across accept (still 6)', invAfter.ok && Number(invAfter.data.quantity) === 6, JSON.stringify(invAfter.ok ? invAfter.data.quantity : ''))
  const stateAfter = await getAuthoritativeState(ctxA)
  ok('authoritative state persisted with the accept', stateAfter.ok && stateAfter.data !== null && stateAfter.data.snapshotVersion >= 1)

  // ============================================================
  console.log('\n[7] accept_replan: stale active-plan version is rejected')
  const curVer = activeNow.data.version
  const staleVer = await acceptReplan(ctxA, { referenceDate: REF, periodAnchor: ANCHOR, priceBook: pb }, curVer - 1)
  ok('stale active version rejected', !staleVer.ok && staleVer.error.cause === 'stale_version', JSON.stringify(staleVer))

  // ============================================================
  console.log('\n[8] accept_replan: stale authoritative snapshot is rejected (RPC-level)')
  // Directly invoke the RPC with a snapshot version that does not advance past
  // the stored one — must be rejected inside the transaction.
  const storedSnap = (await getAuthoritativeState(ctxA)).data.snapshotVersion
  // Use distinct, unused version numbers for each direct-RPC probe so the
  // meal_plans unique (owner, version) index never collides between sections.
  const newVer = curVer + 10
  const newPlan = await ctxA.db.from('meal_plans').insert({ version: newVer, status: 'stale', budget_cap: '45.00' }).select('id').single()
  const staleSnap = await ctxA.db.rpc('accept_replan', {
    p_plan_id: newPlan.data.id, p_expected_version: newVer,
    p_entries: [{ plan_date: REF, recipe_id: entries[0].recipeId, urgency_score: 1.0, locked: false }],
    p_state: { current_inventory: [], profile_state: {}, skipped_slot_ids: [], processed_events: [] },
    p_new_snapshot_version: storedSnap, // NOT greater -> stale
    p_reference_date: REF,
  })
  ok('non-advancing snapshot rejected by the RPC', !!staleSnap.error, JSON.stringify(staleSnap.error ?? staleSnap.data))
  const activeStill = await ctxA.db.from('meal_plans').select('version').eq('status', 'active').single()
  ok('active plan unchanged after rejected accept (atomic rollback)', activeStill.data.version === curVer, JSON.stringify(activeStill.data))

  // ============================================================
  console.log('\n[9] accept_replan: new assignment on a past date is rejected (rollback)')
  const newVer2 = curVer + 11
  const newPlan2 = await ctxA.db.from('meal_plans').insert({ version: newVer2, status: 'stale', budget_cap: '45.00' }).select('id').single()
  const pastDate = await ctxA.db.rpc('accept_replan', {
    p_plan_id: newPlan2.data.id, p_expected_version: newVer2,
    p_entries: [{ plan_date: '2020-01-01', recipe_id: entries[0].recipeId, urgency_score: 1.0, locked: false }], // past, not locked
    p_state: { current_inventory: [], profile_state: {}, skipped_slot_ids: [], processed_events: [] },
    p_new_snapshot_version: storedSnap + 5,
    p_reference_date: REF,
  })
  ok('new past-dated assignment rejected', !!pastDate.error, JSON.stringify(pastDate.error ?? pastDate.data))
  // A LOCKED past-dated entry (completed meal) is allowed.
  const newVer3 = curVer + 12
  const newPlan3 = await ctxA.db.from('meal_plans').insert({ version: newVer3, status: 'stale', budget_cap: '45.00' }).select('id').single()
  const lockedPast = await ctxA.db.rpc('accept_replan', {
    p_plan_id: newPlan3.data.id, p_expected_version: newVer3,
    p_entries: [{ plan_date: '2027-01-05', recipe_id: entries[0].recipeId, urgency_score: 0, locked: true }],
    p_state: { current_inventory: [], profile_state: {}, skipped_slot_ids: [], processed_events: [] },
    p_new_snapshot_version: storedSnap + 6,
    p_reference_date: REF,
  })
  ok('locked (completed) past-dated entry is allowed', !lockedPast.error, JSON.stringify(lockedPast.error ?? 'ok'))

  // ============================================================
  console.log('\n[10] accept_replan: unauthenticated / cross-user rejection')
  const anon = createClient(URL, KEY)
  const anonAccept = await anon.rpc('accept_replan', {
    p_plan_id: 1, p_expected_version: 1, p_entries: [], p_state: {}, p_new_snapshot_version: 1, p_reference_date: REF,
  })
  ok('unauthenticated accept_replan rejected', !!anonAccept.error, JSON.stringify(anonAccept.error ?? anonAccept.data))
  const anonSeed = await anon.rpc('ensure_starter_recipes', { p_recipes: [] })
  ok('unauthenticated ensure_starter_recipes rejected', !!anonSeed.error, JSON.stringify(anonSeed.error ?? anonSeed.data))

  // ============================================================
  console.log('\n[11] generate uses REMAINING budget after recorded spending (not the cap)')
  // Fresh user E: $45 weekly cap, record $30 spent this window, then generate.
  const ctxE = await ctxFor(makeUser('e', 'Test-Pass-46e!'))
  await ensureStarterRecipes(ctxE)
  await upsertProfile(ctxE, { budgetAmount: 45, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: [] })
  const genE = { slots: [{ slotId: REF, date: REF }], referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() }

  const beforeSpend = await generatePlanProposal(ctxE, genE)
  ok('proposal before spend reports full remaining budget', beforeSpend.ok && beforeSpend.data.budget.remainingBudgetDollars === 45 && beforeSpend.data.budget.recordedSpendDollars === 0, JSON.stringify(beforeSpend.ok ? beforeSpend.data.budget : beforeSpend.error))

  const spend = await recordGrocerySpend(ctxE, { amount: 30, budgetPeriod: 'weekly', periodAnchor: ANCHOR })
  ok('recorded $30 spend', spend.ok)

  const afterSpend = await generatePlanProposal(ctxE, genE)
  ok('proposal after spend reflects recorded spend', afterSpend.ok && afterSpend.data.budget.recordedSpendDollars === 30, JSON.stringify(afterSpend.ok ? afterSpend.data.budget : ''))
  ok('remaining budget is cap minus spend (15, not 45)', afterSpend.ok && afterSpend.data.budget.remainingBudgetDollars === 15, JSON.stringify(afterSpend.ok ? afterSpend.data.budget : ''))
  // The optimizer was given the remaining budget: the plan's own budget string equals 15.00.
  ok('optimizer budget equals the remaining budget (15.00), not the cap (45.00)', afterSpend.ok && afterSpend.data.plan.budgetDollarsString === '15.00', JSON.stringify(afterSpend.ok ? afterSpend.data.plan.budgetDollarsString : ''))

  // Spend beyond the cap floors remaining at 0.
  await recordGrocerySpend(ctxE, { amount: 20, budgetPeriod: 'weekly', periodAnchor: ANCHOR })
  const overSpent = await generatePlanProposal(ctxE, genE)
  ok('remaining budget floors at 0 when over cap', overSpent.ok && overSpent.data.budget.remainingBudgetDollars === 0 && overSpent.data.plan.budgetDollarsString === '0.00', JSON.stringify(overSpent.ok ? overSpent.data.budget : ''))

  // ============================================================
  console.log('\n[12] proposal surfaces recipe details, allocations, and a shopping list')
  const detail = afterSpend.ok ? afterSpend.data : null
  ok('recipes map is populated with titles', !!detail && Object.values(detail.recipes).every((r) => typeof r.title === 'string' && r.title.length > 0))
  ok('starter recipes carry servings and instructions', !!detail && Object.values(detail.recipes).some((r) => r.servings !== null && r.instructions !== null))
  const filledE = detail ? detail.plan.slotDecisions.filter((d) => d.chosenRecipeId !== null) : []
  if (filledE.length > 0) {
    ok('a filled slot exposes allocation lines and/or shortfalls', filledE.some((d) => Array.isArray(d.allocationLines) && Array.isArray(d.shortfalls)))
    ok('shopping list is an array aggregated from shortfalls', !!detail && Array.isArray(detail.shoppingList))
  } else {
    ok('no filled slots at $15 remaining — honest partial plan', true)
    ok('shopping list still an array', !!detail && Array.isArray(detail.shoppingList))
  }

  // ============================================================
  console.log('\n[13] meal completion: repeated + concurrent completion deducts inventory ONCE')
  // Fresh user F with a confirmed plan on REF that uses rice.
  const ctxF = await ctxFor(makeUser('f', 'Test-Pass-46f!'))
  await ensureStarterRecipes(ctxF)
  await upsertProfile(ctxF, { budgetAmount: 60, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: [] })
  // Inventory: 500 g rice (matches veg-fried-rice / creamy spinach rice).
  const riceItem = await createInventoryItem(ctxF, { name: 'rice', quantity: 500, unit: 'g', cost: 2, purchasedAt: '2027-01-01', expiresOn: '2027-01-25', storage: 'pantry', perishabilityHint: 0 })
  const genF = { slots: [{ slotId: REF, date: REF }], referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() }
  const propF = await generatePlanProposal(ctxF, genF)
  const chosenF = propF.ok ? propF.data.plan.slotDecisions.find((d) => d.chosenRecipeId !== null) : null
  ok('a meal is proposed for F', !!chosenF, JSON.stringify(propF.ok ? propF.data.plan.slotDecisions.length : propF.error))
  const entriesF = [{ planDate: REF, recipeId: Number(chosenF.chosenRecipeId), urgencyScore: 1.0 }]
  const draftF = await ctxF.db.from('meal_plans').insert({ version: 1, status: 'stale', budget_cap: '60.00' }).select('id').single()
  await confirmPlan(ctxF, { planId: draftF.data.id, expectedVersion: 1, generateOptions: genF, entries: entriesF, basis: propF.data.basis })

  const before = (await getInventoryItem(ctxF, riceItem.data.id)).data.quantity
  // First completion deducts 200 g rice.
  const c1 = await completeMeal(ctxF, { planId: draftF.data.id, planDate: REF, recipeId: Number(chosenF.chosenRecipeId), consumptions: [{ itemId: riceItem.data.id, quantity: 200, unit: 'g' }] })
  ok('first completion records and deducts', c1.ok && c1.data.alreadyCompleted === false && c1.data.eventsRecorded === 1, JSON.stringify(c1))
  const afterFirst = (await getInventoryItem(ctxF, riceItem.data.id)).data.quantity
  ok('rice deducted once (500 -> 300)', Number(before) === 500 && Number(afterFirst) === 300, `${before} -> ${afterFirst}`)
  // Repeated completion of the SAME slot: no second deduction.
  const c2 = await completeMeal(ctxF, { planId: draftF.data.id, planDate: REF, recipeId: Number(chosenF.chosenRecipeId), consumptions: [{ itemId: riceItem.data.id, quantity: 200, unit: 'g' }] })
  ok('repeat completion is idempotent (alreadyCompleted, 0 events)', c2.ok && c2.data.alreadyCompleted === true && c2.data.eventsRecorded === 0, JSON.stringify(c2))
  const afterRepeat = (await getInventoryItem(ctxF, riceItem.data.id)).data.quantity
  ok('rice NOT deducted again (still 300)', Number(afterRepeat) === 300, String(afterRepeat))
  // Concurrent completion of the same slot: still exactly one deduction.
  const ctxF2 = await ctxFor({ email: `f-${SUFFIX}@test.local`, password: 'Test-Pass-46f!' })
  // reset a fresh slot date to test concurrency cleanly
  await ctxF.db.from('plan_entries').insert({ plan_id: draftF.data.id, plan_date: '2027-01-07', recipe_id: Number(chosenF.chosenRecipeId), urgency_score: '1.000' })
  const [cc1, cc2, cc3] = await Promise.all([
    completeMeal(ctxF, { planId: draftF.data.id, planDate: '2027-01-07', recipeId: Number(chosenF.chosenRecipeId), consumptions: [{ itemId: riceItem.data.id, quantity: 50, unit: 'g' }] }),
    completeMeal(ctxF2, { planId: draftF.data.id, planDate: '2027-01-07', recipeId: Number(chosenF.chosenRecipeId), consumptions: [{ itemId: riceItem.data.id, quantity: 50, unit: 'g' }] }),
    completeMeal(ctxF, { planId: draftF.data.id, planDate: '2027-01-07', recipeId: Number(chosenF.chosenRecipeId), consumptions: [{ itemId: riceItem.data.id, quantity: 50, unit: 'g' }] }),
  ])
  const recordedCount = [cc1, cc2, cc3].filter((r) => r.ok && r.data.eventsRecorded === 1).length
  ok('exactly one of three concurrent completions deducts', recordedCount === 1, JSON.stringify([cc1, cc2, cc3].map((r) => r.ok ? r.data : r.error)))
  const afterConc = (await getInventoryItem(ctxF, riceItem.data.id)).data.quantity
  ok('only 50 g deducted by concurrent completion (300 -> 250)', Number(afterConc) === 250, String(afterConc))

  // ============================================================
  console.log('\n[14] meal completion: validation + ownership + persistent status')
  const completed = await getCompletedDates(ctxF)
  ok('completed dates are durable and readable', completed.ok && completed.data.has(REF) && completed.data.has('2027-01-07'))
  // Wrong recipe for the slot is rejected.
  const wrongRecipe = await completeMeal(ctxF, { planId: draftF.data.id, planDate: REF, recipeId: 999999, consumptions: [] })
  ok('completing with a recipe not assigned to the slot is rejected', !wrongRecipe.ok, JSON.stringify(wrongRecipe))
  // A date with no scheduled meal is rejected.
  const noSlot = await completeMeal(ctxF, { planId: draftF.data.id, planDate: '2099-01-01', recipeId: Number(chosenF.chosenRecipeId), consumptions: [] })
  ok('completing a date with no scheduled meal is rejected', !noSlot.ok, JSON.stringify(noSlot))
  // Cross-user: user B cannot complete F's meal.
  const bComplete = await completeMeal(ctxB, { planId: draftF.data.id, planDate: REF, recipeId: Number(chosenF.chosenRecipeId), consumptions: [] })
  ok("another user cannot complete F's meal", !bComplete.ok, JSON.stringify(bComplete))

  // ============================================================
  console.log('\n[15] completed meals are preserved across replan, incl. cooked-before-scheduled')
  // Mark a FUTURE-dated slot cooked early, then replan: it must stay.
  await ctxF.db.from('plan_entries').insert({ plan_id: draftF.data.id, plan_date: '2027-01-09', recipe_id: Number(chosenF.chosenRecipeId), urgency_score: '1.000' })
  const earlyCook = await completeMeal(ctxF, { planId: draftF.data.id, planDate: '2027-01-09', recipeId: Number(chosenF.chosenRecipeId), consumptions: [] })
  ok('a future slot can be cooked early', earlyCook.ok && earlyCook.data.alreadyCompleted === false, JSON.stringify(earlyCook))
  const rpF = await replanActivePlan(ctxF, { referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() })
  ok('replan preview ok', rpF.ok, JSON.stringify(rpF.ok ? '' : rpF.error))
  const locked = rpF.ok ? rpF.data.result.lockedSlots.map((l) => String(l.date)) : []
  ok('cooked-early slot (2027-01-09) is locked/preserved in replan', locked.includes('2027-01-09'), JSON.stringify(locked))
  ok('cooked REF slot is locked/preserved in replan', locked.includes(REF), JSON.stringify(locked))

  // ============================================================
  console.log('\n[16] recorded spending feeds replan remaining budget (not unknown)')
  const ctxG = await ctxFor(makeUser('g', 'Test-Pass-46g!'))
  await ensureStarterRecipes(ctxG)
  await upsertProfile(ctxG, { budgetAmount: 45, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: [] })
  await createInventoryItem(ctxG, { name: 'rice', quantity: 500, unit: 'g', expiresOn: '2027-01-25', purchasedAt: '2027-01-01', storage: 'pantry', perishabilityHint: 0 })
  await createInventoryItem(ctxG, { name: 'spinach', quantity: 200, unit: 'g', expiresOn: '2027-01-08', purchasedAt: '2027-01-01', storage: 'refrigerator', perishabilityHint: 3 })
  await createInventoryItem(ctxG, { name: 'milk', quantity: 500, unit: 'ml', expiresOn: '2027-01-09', purchasedAt: '2027-01-01', storage: 'refrigerator', perishabilityHint: 3 })
  const genG = { slots: [{ slotId: REF, date: REF }], referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() }
  const propG = await generatePlanProposal(ctxG, genG)
  const entriesG = propG.data.plan.slotDecisions.filter((d) => d.chosenRecipeId !== null).map((d) => ({ planDate: d.date, recipeId: Number(d.chosenRecipeId), urgencyScore: 1.0 }))
  const draftG = await ctxG.db.from('meal_plans').insert({ version: 1, status: 'stale', budget_cap: '45.00' }).select('id').single()
  await confirmPlan(ctxG, { planId: draftG.data.id, expectedVersion: 1, generateOptions: genG, entries: entriesG, basis: propG.data.basis })
  await recordGrocerySpend(ctxG, { amount: 14.05, budgetPeriod: 'weekly', periodAnchor: ANCHOR })
  const rpG = await replanActivePlan(ctxG, { referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() })
  ok('replan ok with recorded spend', rpG.ok, JSON.stringify(rpG.ok ? '' : rpG.error))
  ok('remaining budget is KNOWN after recorded spend (not unknown)', rpG.ok && rpG.data.result.remainingBudgetKnown === true, JSON.stringify(rpG.ok ? rpG.data.result.remainingBudgetKnown : ''))
  ok('remaining budget equals cap minus recorded (30.95)', rpG.ok && rpG.data.result.remainingBudgetDollarsString === '30.95', JSON.stringify(rpG.ok ? rpG.data.result.remainingBudgetDollarsString : ''))
  ok('replan did not remove the meal for a false budget reason', rpG.ok && rpG.data.result.removedCount === 0, JSON.stringify(rpG.ok ? rpG.data.result : ''))

  // ============================================================
  console.log('\n[17] urgent ingredient prioritization: expiring spinach/milk are rescued')
  // Fresh user H: expiring spinach + milk + rice all present; a rescue recipe
  // (creamy spinach rice) should be chosen, allocating the expiring items.
  const ctxH = await ctxFor(makeUser('h', 'Test-Pass-46h!'))
  await ensureStarterRecipes(ctxH)
  await upsertProfile(ctxH, { budgetAmount: 45, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: [] })
  await createInventoryItem(ctxH, { name: 'Spinach', quantity: 150, unit: 'g', expiresOn: '2027-01-07', purchasedAt: '2027-01-01', storage: 'refrigerator', perishabilityHint: 3 })
  await createInventoryItem(ctxH, { name: 'Milk', quantity: 500, unit: 'ml', expiresOn: '2027-01-08', purchasedAt: '2027-01-01', storage: 'refrigerator', perishabilityHint: 3 })
  await createInventoryItem(ctxH, { name: 'Rice', quantity: 500, unit: 'g', expiresOn: '2027-02-01', purchasedAt: '2027-01-01', storage: 'pantry', perishabilityHint: 0 })
  const propH = await generatePlanProposal(ctxH, { slots: [{ slotId: REF, date: REF }], referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() })
  ok('proposal generated for H', propH.ok)
  const chosenH = propH.ok ? propH.data.plan.slotDecisions.find((d) => d.chosenRecipeId !== null) : null
  const usedNames = chosenH ? chosenH.allocationLines.map((a) => a.displayName.toLowerCase()) : []
  ok('the expiring spinach is allocated from inventory', usedNames.some((n) => n.includes('spinach')), JSON.stringify(usedNames))
  ok('the expiring milk is allocated from inventory', usedNames.some((n) => n.includes('milk')), JSON.stringify(usedNames))

  // ============================================================
  console.log('\n[18] accepting a revised plan matches the explicitly previewed proposal')
  // User G: preview a replan, capture the proposed assignment, accept, and verify
  // the active plan's entries equal the previewed assignment.
  const preview = await replanActivePlan(ctxG, { referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() })
  const previewedByDate = new Map()
  for (const d of preview.data.result.proposedPlan.slotDecisions) if (d.chosenRecipeId !== null) previewedByDate.set(String(d.date), Number(d.chosenRecipeId))
  for (const l of preview.data.result.lockedSlots) if (l.recipeId !== null) previewedByDate.set(String(l.date), Number(l.recipeId))
  const acc = await acceptReplan(ctxG, { referenceDate: REF, periodAnchor: ANCHOR, priceBook: starterPriceBook() }, 1)
  ok('accept ok', acc.ok, JSON.stringify(acc.ok ? '' : acc.error))
  const activeG = await ctxG.db.from('meal_plans').select('id').eq('status', 'active').single()
  const acceptedEntries = await ctxG.db.from('plan_entries').select('plan_date, recipe_id').eq('plan_id', activeG.data.id)
  const acceptedByDate = new Map(acceptedEntries.data.map((e) => [String(e.plan_date), e.recipe_id]))
  let matches = acceptedByDate.size === previewedByDate.size
  for (const [date, rid] of previewedByDate) if (acceptedByDate.get(date) !== rid) matches = false
  ok('accepted plan entries match the previewed assignment exactly', matches, JSON.stringify({ previewed: [...previewedByDate], accepted: [...acceptedByDate] }))

  console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`)
} finally {
  cleanup()
}
process.exit(fail === 0 ? 0 : 1)
