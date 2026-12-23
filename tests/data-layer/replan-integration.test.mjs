// Phase 4.4.4 integration tests: adaptive replan, persistence across requests,
// event replay/stale rejection, fixed budget-period enforcement, cross-user
// isolation, unauthenticated rejection, tampered/stale proposal rejection,
// unknown-price and unknown-spending behaviour, and read-only proposals.
//
// Each "request" builds its OWN AppContext from a fresh sign-in, the same way
// context.ts does, so state persistence is exercised across separate contexts
// (separate Node clients) rather than one shared session. Assumes a clean DB.
import { createClient } from '@aws-amplifygen3/backend-client-js'

import { upsertProfile } from '../../src/lib/app/profile.ts'
import { createInventoryItem, getInventoryItem } from '../../src/lib/app/inventory.ts'
import { recordConsumption } from '../../src/lib/app/consumption.ts'
import {
  generatePlanProposal, confirmPlan, getAuthoritativeState,
  replanActivePlan, acceptReplan,
} from '../../src/lib/app/planning.ts'
import { buildValidatedPriceBook, emptyPriceBook } from '../../src/lib/app/pricebook.ts'

const URL = 'http://localhost:3001', KEY = 'hpk_v1.local'
const A = { email: 'p444a@test.local', password: 'Test-Pass-444a!' }
const B = { email: 'p444b@test.local', password: 'Test-Pass-444b!' }

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  PASS', n) } else { fail++; console.log('  FAIL', n, x) } }

// A fresh AppContext per call = a separate request/session.
async function newRequest(creds) {
  const signin = createClient(URL, KEY)
  const si = await signin.auth.signIn.email(creds)
  if (si.error) throw new Error('sign-in: ' + JSON.stringify(si.error))
  const sess = await signin.auth.getSession()
  const token = sess.data.session.access_token
  return { userId: sess.data.session.user.id, db: createClient(URL, KEY, { webTokenProvider: () => token }) }
}

const REF = '2027-01-06'
const ANCHOR = '2027-01-04' // Monday; weekly window 2027-01-04 .. 2027-01-10

// ---- Setup: profile, recipe, inventory, and an active plan for user A ----
{
  const ctx = await newRequest(A)
  await upsertProfile(ctx, { budgetAmount: 50, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: [] })
  // recipe needs carrots
  const recipe = await ctx.db.from('recipes').insert({
    title: 'Carrot stew', ingredients: [{ name: 'carrot', quantity: '2', unit: 'piece' }],
    cost_per_serving: '2.00', prep_minutes: 10,
  }).select('id').single()
  globalThis.__recipeId = recipe.data.id
  // inventory: 6 carrots, dated within the week
  const inv = await createInventoryItem(ctx, { name: 'carrot', quantity: 6, unit: 'piece', cost: 3, purchasedAt: '2027-01-01', expiresOn: '2027-01-20', storage: 'refrigerator', perishabilityHint: 2 })
  globalThis.__itemId = inv.data.id
  // a draft plan to confirm (two in-window slots + one OUT-of-window slot)
  const draft = await ctx.db.from('meal_plans').insert({ version: 1, status: 'stale', budget_cap: '50.00' }).select('id,version').single()
  globalThis.__planId = draft.data.id
}
const recipeId = globalThis.__recipeId
const itemId = globalThis.__itemId
const planId = globalThis.__planId

// ============================================================
console.log('\n[1] read-only proposal generation persists nothing')
{
  const ctx = await newRequest(A)
  const before = {
    plans: (await ctx.db.from('meal_plans').select('id')).data.length,
    entries: (await ctx.db.from('plan_entries').select('id')).data.length,
    state: (await ctx.db.from('replan_state').select('id')).data.length,
  }
  const prop = await generatePlanProposal(ctx, { slots: [{ slotId: '2027-01-06', date: '2027-01-06' }], referenceDate: REF })
  ok('proposal ok', prop.ok, JSON.stringify(prop.ok ? '' : prop.error))
  const after = {
    plans: (await ctx.db.from('meal_plans').select('id')).data.length,
    entries: (await ctx.db.from('plan_entries').select('id')).data.length,
    state: (await ctx.db.from('replan_state').select('id')).data.length,
  }
  ok('no rows written by proposal', before.plans === after.plans && before.entries === after.entries && before.state === after.state)
}

// ============================================================
console.log('\n[2] unknown-price behaviour: required purchase stays confirmation-required')
{
  const ctx = await newRequest(A)
  // Isolate the pricing behaviour: temporarily hide the cheap feasible recipe so
  // the ONLY candidate needs MORE carrots than inventory. With NO price book the
  // required purchase has no price -> the engine must flag confirmation-required,
  // never treat it as free (it cannot fill the slot for free).
  await ctx.db.from('recipes').update({ deleted_at: new Date().toISOString() }).eq('id', recipeId)
  const hungry = await ctx.db.from('recipes').insert({
    title: 'Big carrot feast', ingredients: [{ name: 'carrot', quantity: '100', unit: 'piece' }],
    cost_per_serving: '2.00', prep_minutes: 10,
  }).select('id').single()
  const propNoPrice = await generatePlanProposal(ctx, {
    slots: [{ slotId: '2027-01-06', date: '2027-01-06' }], referenceDate: REF, priceBook: emptyPriceBook(),
  })
  ok('proposal generated with empty price book', propNoPrice.ok, JSON.stringify(propNoPrice.ok ? '' : propNoPrice.error))
  // Unknown price for a required purchase must NOT look free: either the plan is
  // confirmation-required, or the slot is left unfilled with an unpriced-purchase
  // shortfall — in no case is the purchase costed at zero and silently accepted.
  const dec = propNoPrice.ok ? propNoPrice.data.plan.slotDecisions[0] : null
  const notFree = propNoPrice.ok && (
    propNoPrice.data.plan.requiresConfirmation === true ||
    (dec && dec.chosenRecipeId === null) ||
    (dec && dec.hasUnpricedPurchase === true)
  )
  ok('unpriced required purchase never treated as free', notFree, JSON.stringify(propNoPrice.ok ? { rc: propNoPrice.data.plan.requiresConfirmation, dec } : propNoPrice.error))

  // With a VALID price book entry for carrots, the purchase is now priced.
  const { priceBook } = buildValidatedPriceBook([{ ingredient: 'carrot', unit: 'piece', pricePerUnitDollars: 0.5 }])
  const propPriced = await generatePlanProposal(ctx, {
    slots: [{ slotId: '2027-01-06', date: '2027-01-06' }], referenceDate: REF, priceBook,
  })
  ok('priced proposal computes a purchase total (not null)', propPriced.ok && propPriced.data.plan.totalPurchaseDollarsString !== null, JSON.stringify(propPriced.ok ? { t: propPriced.data.plan.totalPurchaseDollarsString } : propPriced.error))
  // restore the cheap recipe; remove the hungry one so later proposals are clean
  await ctx.db.from('recipes').update({ deleted_at: null }).eq('id', recipeId)
  await ctx.db.from('recipes').update({ deleted_at: new Date().toISOString() }).eq('id', hungry.data.id)
}

// Helper: the generate options the plan is confirmed against (one in-window slot
// the engine can fill from inventory).
const GEN = { slots: [{ slotId: '2027-01-06', date: '2027-01-06' }], referenceDate: REF, periodAnchor: ANCHOR }
function engineEntries(prop) {
  return prop.data.plan.slotDecisions.filter((d) => d.chosenRecipeId !== null).map((d) => ({ planDate: d.date, recipeId: d.chosenRecipeId, urgencyScore: 1.0 }))
}

// ============================================================
console.log('\n[3] tampered / stale / altered proposal rejection on confirm')
{
  const ctx = await newRequest(A)
  const prop = await generatePlanProposal(ctx, GEN)
  const basis = prop.data.basis
  const entries = engineEntries(prop)
  ok('engine filled the slot (setup sane)', entries.length === 1, JSON.stringify(prop.data.plan.slotDecisions))

  // (a) tampered basis hash -> stale_basis
  const tampered = await confirmPlan(ctx, { planId, expectedVersion: 1, generateOptions: GEN, entries, basis: { ...basis, inputsHash: 'deadbeef' } })
  ok('tampered basis hash rejected (stale_basis)', !tampered.ok && tampered.error.cause === 'stale_basis', JSON.stringify(tampered))

  // (b) altered entry: valid-looking but a DIFFERENT (forged) recipe id ->
  // altered_entries (does not match the engine proposal).
  const altered = await confirmPlan(ctx, { planId, expectedVersion: 1, generateOptions: GEN, entries: [{ planDate: '2027-01-06', recipeId: 9999999, urgencyScore: 1.0 }], basis })
  ok('altered entry (wrong recipe) rejected (altered_entries)', !altered.ok && altered.error.cause === 'altered_entries', JSON.stringify(altered))

  // (c) added extra entry the engine did not propose -> altered_entries (count).
  const addedExtra = await confirmPlan(ctx, { planId, expectedVersion: 1, generateOptions: GEN, entries: [...entries, { planDate: '2027-01-08', recipeId, urgencyScore: 1.0 }], basis })
  ok('added extra entry rejected (altered_entries)', !addedExtra.ok && addedExtra.error.cause === 'altered_entries', JSON.stringify(addedExtra))

  // (d) stale proposal: mutate inventory after generating, then confirm.
  const propStale = await generatePlanProposal(ctx, GEN)
  await createInventoryItem(ctx, { name: 'onion', quantity: 2, unit: 'piece', expiresOn: '2027-01-15', purchasedAt: '2027-01-01' })
  const stale = await confirmPlan(ctx, { planId, expectedVersion: 1, generateOptions: GEN, entries: engineEntries(propStale), basis: propStale.data.basis })
  ok('stale proposal rejected (stale_basis)', !stale.ok && stale.error.cause === 'stale_basis', JSON.stringify(stale))

  // (e) malformed basis / missing generateOptions -> validation
  const malformed = await confirmPlan(ctx, { planId, expectedVersion: 1, generateOptions: GEN, entries, basis: { activePlanVersion: null, inputsHash: 123, referenceDate: 'nope' } })
  ok('malformed basis rejected (validation)', !malformed.ok && malformed.error.code === 'validation', JSON.stringify(malformed))
}

// ============================================================
console.log('\n[4] legitimate confirmation succeeds (regenerate-and-match)')
{
  const ctx = await newRequest(A)
  const prop = await generatePlanProposal(ctx, GEN)
  const entries = engineEntries(prop)
  const good = await confirmPlan(ctx, { planId, expectedVersion: 1, generateOptions: GEN, entries, basis: prop.data.basis })
  ok('legitimate confirm succeeds', good.ok && good.data.entryCount === entries.length, JSON.stringify(good))
  const active = await ctx.db.from('meal_plans').select('status').eq('id', planId).single()
  ok('plan active after confirm', active.data?.status === 'active')
}

// ============================================================
console.log('\n[5] actual consumption then replan; no double deduction')
{
  // Request 1: record consumption of 4 carrots (6 -> 2) via the RPC.
  const ctx1 = await newRequest(A)
  const cons = await recordConsumption(ctx1, { itemId, eventType: 'used', quantity: 4, unit: 'piece', value: 2.0 })
  ok('consumption recorded (remaining 2)', cons.ok && cons.data.remainingQuantity === 2, JSON.stringify(cons))

  // Request 2 (separate context): replan. DB quantity is already net (2).
  const ctx2 = await newRequest(A)
  const rp = await replanActivePlan(ctx2, { referenceDate: REF, periodAnchor: ANCHOR })
  ok('replan produced a proposal', rp.ok, JSON.stringify(rp.ok ? '' : rp.error))
  const carrotBatch = rp.ok ? rp.data.nextState.currentInventory.find((b) => Number(b.itemId) === Number(itemId)) : null
  ok('replan snapshot uses net quantity (2), not re-deducted', carrotBatch && carrotBatch.quantity === 2, JSON.stringify(carrotBatch))
  const processedIds = rp.ok ? rp.data.nextState.nextProcessedEvents.map((p) => p.eventId) : []
  ok('recorded consumption event is marked processed', processedIds.some((id) => id.startsWith('ce-')), JSON.stringify(processedIds))

  // Request 3: accept the replan -> server RECOMPUTES and applies atomically as a
  // new plan version (the active plan was v1 after [4]). No client state.
  const ctx3 = await newRequest(A)
  const accepted = await acceptReplan(ctx3, { referenceDate: REF, periodAnchor: ANCHOR }, 1)
  ok('replan accepted and applied atomically (new version)', accepted.ok, JSON.stringify(accepted.ok ? '' : accepted.error))
  // Completed consumption is preserved and NOT re-deducted: inventory still 2.
  const inv = await getInventoryItem(ctx3, itemId)
  ok('inventory unchanged by acceptance (no double deduction, still 2)', inv.ok && Number(inv.data.quantity) === 2, JSON.stringify(inv.ok ? inv.data.quantity : inv.error))
  const activeNow = await ctx3.db.from('meal_plans').select('version').eq('status', 'active').single()
  ok('a new active plan version exists after acceptance', (activeNow.data?.version ?? 0) >= 2, JSON.stringify(activeNow.data))
}

// ============================================================
console.log('\n[6] persistent state across separate requests')
{
  const ctx = await newRequest(A)
  const state = await getAuthoritativeState(ctx)
  ok('authoritative state readable in a new request', state.ok && state.data !== null)
  ok('snapshotVersion advanced past 0', state.ok && state.data.snapshotVersion >= 1, JSON.stringify(state.ok ? state.data.snapshotVersion : ''))
  ok('processed consumption persisted across requests', state.ok && state.data.nextProcessedEvents.some((p) => p.eventId.startsWith('ce-')))
}

// ============================================================
console.log('\n[7] duplicate event replay and stale event rejection')
{
  const ctx = await newRequest(A)
  // Replay the SAME consumption again as an explicit event with the same id and
  // payload: it is already processed, so it must NOT deduct again.
  const prior = (await getAuthoritativeState(ctx)).data
  const dupEventId = prior.nextProcessedEvents.find((p) => p.eventId.startsWith('ce-')).eventId
  const rp = await replanActivePlan(ctx, {
    referenceDate: REF, periodAnchor: ANCHOR,
    events: [{ kind: 'consumption', eventId: dupEventId, occurredAt: '2027-01-05T10:00:00Z', itemId, quantity: 4, unit: 'piece' }],
  })
  ok('replan with duplicate event ok', rp.ok, JSON.stringify(rp.ok ? '' : rp.error))
  const carrot = rp.ok ? rp.data.nextState.currentInventory.find((b) => Number(b.itemId) === Number(itemId)) : null
  ok('duplicate consumption replay does NOT deduct again (still 2)', carrot && carrot.quantity === 2, JSON.stringify(carrot))

  // Stale/conflicting replay: SAME id, DIFFERENT payload -> conflicting, rejected.
  const rp2 = await replanActivePlan(ctx, {
    referenceDate: REF, periodAnchor: ANCHOR,
    events: [{ kind: 'consumption', eventId: dupEventId, occurredAt: '2027-01-05T10:00:00Z', itemId, quantity: 1, unit: 'piece' }],
  })
  ok('conflicting replay surfaces a conflicting event id', rp2.ok && rp2.data.result.conflictingEventIds.includes(dupEventId), JSON.stringify(rp2.ok ? rp2.data.result.conflictingEventIds : rp2.error))
  const carrot2 = rp2.ok ? rp2.data.nextState.currentInventory.find((b) => Number(b.itemId) === Number(itemId)) : null
  ok('conflicting replay does not deduct (still 2)', carrot2 && carrot2.quantity === 2, JSON.stringify(carrot2))
}

// ============================================================
console.log('\n[8] fixed budget-period enforcement')
{
  const ctx = await newRequest(A)
  // Add an OUT-of-window plan entry (2027-01-20) and an IN-window entry
  // (2027-01-06) directly to the CURRENT active plan, so the window filter has
  // both to distinguish. (Inserted directly to exercise the replan horizon's
  // period filtering specifically.)
  const activePlan = await ctx.db.from('meal_plans').select('id').eq('status', 'active').single()
  const activePlanId = activePlan.data.id
  await ctx.db.from('plan_entries').insert({ plan_id: activePlanId, plan_date: '2027-01-20', recipe_id: recipeId, urgency_score: '1.000' })
  await ctx.db.from('plan_entries').insert({ plan_id: activePlanId, plan_date: '2027-01-06', recipe_id: recipeId, urgency_score: '1.000' })
  const rp = await replanActivePlan(ctx, { referenceDate: REF, periodAnchor: ANCHOR })
  ok('replan ok', rp.ok, JSON.stringify(rp.ok ? '' : rp.error))
  const slotDates = rp.ok ? rp.data.result.diffs.map((d) => d.date) : []
  ok('out-of-window slot (2027-01-20) excluded from replan horizon', !slotDates.includes('2027-01-20'), JSON.stringify(slotDates))
  ok('in-window slot (2027-01-06) present', slotDates.includes('2027-01-06'), JSON.stringify(slotDates))
}

// ============================================================
console.log('\n[9] unknown-spending behaviour: unknown remaining budget')
{
  const ctx = await newRequest(A)
  // otherActualSpend unknown (null) -> remaining budget unknown in the result.
  const rp = await replanActivePlan(ctx, {
    referenceDate: REF, periodAnchor: ANCHOR, otherActualSpendDollarsString: null,
  })
  ok('replan ok', rp.ok, JSON.stringify(rp.ok ? '' : rp.error))
  ok('unknown other spend -> remaining budget known is false', rp.ok && rp.data.result.remainingBudgetKnown === false, JSON.stringify(rp.ok ? { k: rp.data.result.remainingBudgetKnown } : ''))

  // A KNOWN zero other spend -> remaining budget known.
  const rp2 = await replanActivePlan(ctx, {
    referenceDate: REF, periodAnchor: ANCHOR, otherActualSpendDollarsString: '0.00',
  })
  ok('known 0.00 other spend -> remaining budget known', rp2.ok && rp2.data.result.remainingBudgetKnown === true)
}

// ============================================================
console.log('\n[10] cross-user isolation and unauthenticated rejection')
{
  const ctxB = await newRequest(B)
  const bReplan = await replanActivePlan(ctxB, { referenceDate: REF, periodAnchor: ANCHOR })
  ok("B has no active plan to replan (A's is isolated)", !bReplan.ok && bReplan.error.code === 'not_found', JSON.stringify(bReplan))
  const bState = await getAuthoritativeState(ctxB)
  ok("B sees no authoritative state of A", bState.ok && bState.data === null)

  // Unauthenticated: an anon client (no sign-in) acting as a context.
  const anon = { userId: 'anon', db: createClient(URL, KEY) }
  const anonState = await getAuthoritativeState(anon)
  // anon has no grant/policy on the table: the read is denied (42501) or returns
  // no rows. Either way, no owner data is leaked to an unauthenticated caller.
  const anonDenied = (!anonState.ok && anonState.error.cause === '42501') || (anonState.ok && anonState.data === null)
  ok('unauthenticated read returns no owner data (denied or empty)', anonDenied, JSON.stringify(anonState))
  const anonConsume = await recordConsumption(anon, { itemId, eventType: 'used', quantity: 1, unit: 'piece' })
  ok('unauthenticated consumption is rejected (RPC requires auth)', !anonConsume.ok, JSON.stringify(anonConsume))
  const anonConfirm = await confirmPlan(anon, {
    planId, expectedVersion: 1, generateOptions: GEN, entries: [{ planDate: '2027-01-06', recipeId, urgencyScore: 1 }],
    basis: { activePlanVersion: 1, inputsHash: 'x', referenceDate: REF },
  })
  ok('unauthenticated confirm cannot act on another user plan', !anonConfirm.ok, JSON.stringify(anonConfirm))
}

// ============================================================
console.log('\n[11] forged authoritative state cannot be persisted')
{
  // acceptReplan takes only ReplanOptions, never a state payload: there is no
  // API surface through which a client can submit authoritative state. A forged
  // snapshotVersion / processed-events list a client might try to inject is
  // simply ignored, because the server recomputes everything from the DB.
  const ctx = await newRequest(A)
  const activeBefore = await ctx.db.from('meal_plans').select('version').eq('status', 'active').single()
  const expectVer = activeBefore.data.version

  // A caller attempts to "accept" with extra forged fields on the options object
  // (snapshotVersion, nextState, processedEvents). These are NOT parameters of
  // acceptReplan and must have no effect on what is persisted — the server
  // recomputes everything from the DB.
  const forgedOptions = {
    referenceDate: REF, periodAnchor: ANCHOR,
    snapshotVersion: 999999,
    nextState: { snapshotVersion: 999999, nextProcessedEvents: [{ eventId: 'forged', fingerprint: 'forged' }] },
    processedEvents: [{ eventId: 'forged', fingerprint: 'forged' }],
  }
  const accepted = await acceptReplan(ctx, forgedOptions, expectVer)
  ok('accept ignores forged fields and applies recomputed state', accepted.ok, JSON.stringify(accepted.ok ? '' : accepted.error))

  const stored = await getAuthoritativeState(ctx)
  ok('persisted snapshotVersion is the server-computed one, not 999999', stored.ok && stored.data.snapshotVersion !== 999999, JSON.stringify(stored.ok ? stored.data.snapshotVersion : ''))
  const hasForged = stored.ok ? stored.data.nextProcessedEvents.some((p) => p.eventId === 'forged') : true
  ok('no forged processed-event leaked into stored state', stored.ok && hasForged === false, JSON.stringify(stored.ok ? stored.data.nextProcessedEvents : ''))
}

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`)
process.exit(fail === 0 ? 0 : 1)
