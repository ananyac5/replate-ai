// Phase 4.5 integration tests: the service surface the Dashboard, Inventory, and
// Settings screens rely on, over the Data API as signed-in synthetic users.
// Focuses on what this phase ADDED — removeInventoryItem (delete + FK-restrict
// conflict) — plus cross-user isolation of the screens' reads and the fixed
// budget-period spend read. The broader service behaviour is covered by the
// app-services and replan-integration suites. Assumes a clean DB.
import { createClient } from '@aws-amplifygen3/backend-client-js'

import { upsertProfile, getProfile } from '../../src/lib/app/profile.ts'
import {
  createInventoryItem, listInventory, updateInventoryMetadata, removeInventoryItem,
} from '../../src/lib/app/inventory.ts'
import { recordConsumption } from '../../src/lib/app/consumption.ts'
import { recordGrocerySpend, actualSpendForWindow } from '../../src/lib/app/spend.ts'
import { currentPeriodAnchor } from '../../src/lib/app/anchor.ts'

const URL = 'http://localhost:3001', KEY = 'hpk_v1.local'
const A = { email: 'p445a@test.local', password: 'Test-Pass-445a!' }
const B = { email: 'p445b@test.local', password: 'Test-Pass-445b!' }

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  PASS', n) } else { fail++; console.log('  FAIL', n, x) } }

async function ctxFor(creds) {
  const signin = createClient(URL, KEY)
  const si = await signin.auth.signIn.email(creds)
  if (si.error) throw new Error('sign-in: ' + JSON.stringify(si.error))
  const sess = await signin.auth.getSession()
  const token = sess.data.session.access_token
  return { userId: sess.data.session.user.id, db: createClient(URL, KEY, { webTokenProvider: () => token }) }
}

const ctxA = await ctxFor(A)
const ctxB = await ctxFor(B)

const TODAY = '2027-01-06'

// ============================================================
console.log('\n[1] Settings: save + read profile, period anchor derivation')
{
  const saved = await upsertProfile(ctxA, { budgetAmount: 60, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: ['vegan'] })
  ok('profile saved', saved.ok, JSON.stringify(saved.ok ? '' : saved.error))
  const got = await getProfile(ctxA)
  ok('profile read back', got.ok && got.data?.budgetAmount === 60 && got.data.budgetPeriod === 'weekly')
  // The screens derive the fixed anchor from the saved period + today.
  const anchor = currentPeriodAnchor('weekly', TODAY)
  ok('weekly anchor is the Monday of the reference week', anchor === '2027-01-04', anchor)
}

// ============================================================
console.log('\n[2] Dashboard: measured spend within the fixed period window')
{
  const anchor = currentPeriodAnchor('weekly', TODAY)
  const s1 = await recordGrocerySpend(ctxA, { amount: 20, budgetPeriod: 'weekly', periodAnchor: anchor })
  ok('spend recorded', s1.ok)
  const s2 = await recordGrocerySpend(ctxA, { amount: 12.5, budgetPeriod: 'weekly', periodAnchor: anchor })
  ok('second spend recorded', s2.ok)
  const sum = await actualSpendForWindow(ctxA, anchor, 'weekly')
  ok('window sum is measured total (32.50)', sum.ok && sum.data.totalDollarsString === '32.50', JSON.stringify(sum))
  // A different window shows nothing (fixed-period attribution).
  const other = await actualSpendForWindow(ctxA, '2027-02-01', 'weekly')
  ok('different window sums to 0.00', other.ok && other.data.totalDollarsString === '0.00')
}

// ============================================================
console.log('\n[3] Inventory: create, edit permitted fields, quantity immutable via edit')
{
  const created = await createInventoryItem(ctxA, { name: 'spinach', quantity: 3, unit: 'bunch', cost: 2, purchasedAt: '2027-01-02', expiresOn: '2027-01-10', storage: 'refrigerator', perishabilityHint: 3 })
  ok('item created', created.ok, JSON.stringify(created.ok ? '' : created.error))
  const id = created.ok ? created.data.id : 0
  const edited = await updateInventoryMetadata(ctxA, id, { storage: 'freezer', cost: 2.5 })
  ok('metadata edited (storage + cost)', edited.ok && edited.data.storage === 'freezer' && Number(edited.data.cost) === 2.5)
  // Quantity cannot be changed through the edit path.
  const qtyAttempt = await updateInventoryMetadata(ctxA, id, { quantity: 99 })
  ok('quantity edit refused (validation)', !qtyAttempt.ok && qtyAttempt.error.code === 'validation')
  globalThis.__noHistItem = id
}

// ============================================================
console.log('\n[4] Inventory: remove an item with NO history succeeds')
{
  const temp = await createInventoryItem(ctxA, { name: 'to-delete', quantity: 1, unit: 'piece' })
  const id = temp.ok ? temp.data.id : 0
  const removed = await removeInventoryItem(ctxA, id)
  ok('item with no history removed', removed.ok, JSON.stringify(removed.ok ? '' : removed.error))
  const list = await listInventory(ctxA)
  ok('removed item no longer listed', list.ok && !list.data.some((i) => i.id === id))
}

// ============================================================
console.log('\n[5] Inventory: remove an item WITH consumption history is refused (FK restrict)')
{
  const item = await createInventoryItem(ctxA, { name: 'rice', quantity: 10, unit: 'g', expiresOn: '2027-02-01', purchasedAt: '2027-01-01' })
  const id = item.ok ? item.data.id : 0
  const cons = await recordConsumption(ctxA, { itemId: id, eventType: 'used', quantity: 4, unit: 'g' })
  ok('consumption recorded against the item', cons.ok && cons.data.remainingQuantity === 6, JSON.stringify(cons))
  const removed = await removeInventoryItem(ctxA, id)
  ok('removal refused as a conflict (history preserved)', !removed.ok && removed.error.code === 'conflict', JSON.stringify(removed))
  const still = await listInventory(ctxA)
  ok('item still present after refused removal', still.ok && still.data.some((i) => i.id === id))
}

// ============================================================
console.log('\n[6] Cross-user isolation across the screens\' reads')
{
  const bProfile = await getProfile(ctxB)
  ok("B sees no profile of A", bProfile.ok && bProfile.data === null)
  const bInv = await listInventory(ctxB)
  ok("B sees none of A's inventory", bInv.ok && bInv.data.length === 0)
  const bSpend = await actualSpendForWindow(ctxB, currentPeriodAnchor('weekly', TODAY), 'weekly')
  ok("B's measured spend window is empty", bSpend.ok && bSpend.data.totalDollarsString === '0.00')
  // B cannot edit or remove A's item.
  const aItem = globalThis.__noHistItem
  const bEdit = await updateInventoryMetadata(ctxB, aItem, { storage: 'pantry' })
  ok("B cannot edit A's item (not found under B's RLS)", !bEdit.ok && bEdit.error.code === 'not_found', JSON.stringify(bEdit))
  const bRemove = await removeInventoryItem(ctxB, aItem)
  ok("B cannot remove A's item (not found under B's RLS)", !bRemove.ok && bRemove.error.code === 'not_found', JSON.stringify(bRemove))
}

// ============================================================
console.log('\n[7] Unauthenticated operations are rejected')
{
  const anon = { userId: 'anon', db: createClient(URL, KEY) }
  const anonCreate = await createInventoryItem(anon, { name: 'x', quantity: 1, unit: 'piece' })
  ok('unauthenticated inventory create rejected', !anonCreate.ok, JSON.stringify(anonCreate))
  const anonSpend = await recordGrocerySpend(anon, { amount: 1, budgetPeriod: 'weekly', periodAnchor: '2027-01-04' })
  ok('unauthenticated spend rejected', !anonSpend.ok, JSON.stringify(anonSpend))
}

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`)
process.exit(fail === 0 ? 0 : 1)
