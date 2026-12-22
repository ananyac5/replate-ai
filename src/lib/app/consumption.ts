import type { AppContext } from './context.ts'
import { assertServer } from './server-guard.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import { isCanonicalUnit, isDecimal } from './validation.ts'

assertServer()

// Service 8: consumption recording through record_consumption. The RPC is the
// only quantity write path; it atomically decrements inventory and inserts the
// event in one transaction, so a single call deducts exactly once and a failed
// call deducts nothing. No double deduction: each invocation is one decrement,
// and idempotency across replans is handled by processed-event fingerprints in
// the authoritative state (service 7), not by re-deducting here.

export type ConsumptionEventType = 'used' | 'expired' | 'discarded'

export interface RecordConsumptionInput {
  itemId: number
  eventType: ConsumptionEventType
  quantity: number
  unit: string
  value?: number | null
  note?: string | null
}

export interface ConsumptionResult {
  eventId: number
  remainingQuantity: number
}

export async function recordConsumption(
  ctx: AppContext,
  input: RecordConsumptionInput,
): Promise<Result<ConsumptionResult>> {
  const fields: Record<string, string> = {}
  if (!Number.isInteger(input.itemId) || input.itemId <= 0) fields.itemId = 'itemId must be a positive integer'
  if (!['used', 'expired', 'discarded'].includes(input.eventType)) fields.eventType = 'invalid event type'
  if (!isDecimal(input.quantity, 3) || input.quantity <= 0) fields.quantity = 'quantity must be a positive number with at most three decimals'
  if (!isCanonicalUnit(input.unit)) fields.unit = 'unit must be canonical'
  if (input.value != null && !isDecimal(input.value, 2, { min: 0 })) fields.value = 'value must be a non-negative amount with at most two decimals'
  if (Object.keys(fields).length > 0) {
    return err('validation', 'consumption failed validation', { fields })
  }

  const { data, error } = await ctx.db.rpc('record_consumption', {
    p_item_id: input.itemId,
    p_event_type: input.eventType,
    p_quantity: input.quantity,
    p_unit: input.unit,
    p_value: input.value ?? null,
    p_note: input.note ?? null,
  })
  if (error) {
    const mapped = fromBackendError(error, 'consumption was rejected')
    return { ok: false, error: mapped }
  }
  // The RPC returns a single row: { event_id, remaining_quantity }.
  const rows = Array.isArray(data) ? data : data ? [data] : []
  const r = rows[0] as { event_id: number; remaining_quantity: number } | undefined
  if (!r) return err('backend', 'consumption returned no result')
  return ok({ eventId: r.event_id, remainingQuantity: Number(r.remaining_quantity) })
}
