// Verifies the "recorded consumption is never deducted twice" guarantee at the two
// layers it lives in:
//  (DB)     record_consumption decrements exactly once per call and is the only write path.
//  (engine) processed-event fingerprints survive the replan_state round-trip, which is
//           what lets the replanner skip an already-folded-in event (tested in [12]).
import { createClient } from '@aws-amplifygen3/backend-client-js'
const URL = 'http://localhost:3001', KEY = 'hpk_v1.local'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  PASS', n) } else { fail++; console.log('  FAIL', n, x) } }

const c = createClient(URL, KEY)
await c.auth.signIn.email({ email: 'p442a@test.local', password: 'Test-Pass-442a!' })

// seed an inventory item with 5.000 pieces
const inv = await c.from('inventory_items').insert({
  name: 'apples', quantity: '5.000', unit: 'piece', cost: '4.00',
  purchased_at: '2027-01-01', storage: 'pantry',
}).select('id,quantity').single()
if (inv.error) { console.log('inventory seed failed:', JSON.stringify(inv.error)); process.exit(2) }
const itemId = inv.data.id

// one valid consumption of 2.000 -> remaining 3.000, exactly one event
const r1 = await c.rpc('record_consumption', {
  p_item_id: itemId, p_event_type: 'used', p_quantity: '2.000', p_unit: 'piece', p_value: '1.60', p_note: 'first',
})
ok('first consumption succeeds', !r1.error, JSON.stringify(r1.error))
const after1 = await c.from('inventory_items').select('quantity').eq('id', itemId).single()
ok('quantity decremented once (5->3)', Number(after1.data.quantity) === 3, 'got ' + after1.data?.quantity)
const ev1 = await c.from('consumption_events').select('id').eq('inventory_item_id', itemId)
ok('exactly one consumption event', ev1.data.length === 1, 'got ' + ev1.data.length)

// over-consumption guard: asking for 10 (>3 remaining) must be rejected, no change
const over = await c.rpc('record_consumption', {
  p_item_id: itemId, p_event_type: 'used', p_quantity: '10.000', p_unit: 'piece', p_value: null, p_note: 'too much',
})
ok('over-consumption rejected', !!over.error, JSON.stringify(over))
const afterOver = await c.from('inventory_items').select('quantity').eq('id', itemId).single()
ok('quantity unchanged after rejected call (still 3)', Number(afterOver.data.quantity) === 3, 'got ' + afterOver.data?.quantity)
const evOver = await c.from('consumption_events').select('id').eq('inventory_item_id', itemId)
ok('still exactly one event (no phantom)', evOver.data.length === 1, 'got ' + evOver.data.length)

// direct UPDATE of quantity must be refused (ledger is the only quantity write path)
const direct = await c.from('inventory_items').update({ quantity: '99.000' }).eq('id', itemId).select('id')
ok('direct quantity UPDATE refused (no rows affected / error)',
   !!direct.error || (direct.data ?? []).length === 0, JSON.stringify(direct))
const afterDirect = await c.from('inventory_items').select('quantity').eq('id', itemId).single()
ok('quantity still 3 after blocked direct update', Number(afterDirect.data.quantity) === 3, 'got ' + afterDirect.data?.quantity)

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`)
process.exit(fail === 0 ? 0 : 1)
