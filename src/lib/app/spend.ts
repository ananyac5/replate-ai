import type { AppContext } from './context.ts'
import { assertServer } from './server-guard.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import { isBudgetPeriod, isDecimal, isValidDate } from './validation.ts'
import { budgetWindow, isWithinWindow } from './period.ts'
import type { BudgetPeriod } from '../engine/optimizer/index.ts'

assertServer()

// Service 9: actual grocery spending through record_grocery_spend, kept
// independent of projected spending and meal-plan versions. The ledger has no
// plan reference; period attribution is by a FIXED persisted anchor. An
// external_ref makes the write idempotent, so a retried record does not
// double-count. Reads sum the ledger for a fixed window only.

export interface RecordSpendInput {
  amount: number
  budgetPeriod: string
  periodAnchor: string
  externalRef?: string | null
  note?: string | null
}

export interface RecordSpendResult {
  spendId: number
  wasDuplicate: boolean
}

export async function recordGrocerySpend(
  ctx: AppContext,
  input: RecordSpendInput,
): Promise<Result<RecordSpendResult>> {
  const fields: Record<string, string> = {}
  if (!isDecimal(input.amount, 2, { min: 0 })) fields.amount = 'amount must be a non-negative amount with at most two decimals'
  if (!isBudgetPeriod(input.budgetPeriod)) fields.budgetPeriod = 'budget period must be weekly or monthly'
  if (!isValidDate(input.periodAnchor)) fields.periodAnchor = 'period anchor must be a valid YYYY-MM-DD date'
  if (input.externalRef != null && (typeof input.externalRef !== 'string' || input.externalRef.length === 0)) {
    fields.externalRef = 'external ref must be a non-empty string when provided'
  }
  if (Object.keys(fields).length > 0) {
    return err('validation', 'grocery spend failed validation', { fields })
  }

  const { data, error } = await ctx.db.rpc('record_grocery_spend', {
    p_amount: input.amount,
    p_budget_period: input.budgetPeriod,
    p_period_anchor: input.periodAnchor,
    p_external_ref: input.externalRef ?? null,
    p_note: input.note ?? null,
  })
  if (error) return { ok: false, error: fromBackendError(error, 'grocery spend was rejected') }

  const rows = Array.isArray(data) ? data : data ? [data] : []
  const r = rows[0] as { spend_id: number; was_duplicate: boolean } | undefined
  if (!r) return err('backend', 'grocery spend returned no result')
  return ok({ spendId: r.spend_id, wasDuplicate: r.was_duplicate })
}

interface SpendRow {
  amount: number
  period_anchor: string
  budget_period: BudgetPeriod
}

// Sum of actual spend within the FIXED window identified by anchor+period.
// Pure float-free summation in integer cents; returns a decimal-dollar string.
export async function actualSpendForWindow(
  ctx: AppContext,
  anchor: string,
  period: BudgetPeriod,
): Promise<Result<{ totalDollarsString: string; count: number }>> {
  if (!isValidDate(anchor) || !isBudgetPeriod(period)) {
    return err('validation', 'invalid window', {
      fields: { anchor: 'invalid', period: 'invalid' },
    })
  }
  const window = budgetWindow(anchor, period)
  const { data, error } = await ctx.db
    .from('grocery_spend')
    .select('amount, period_anchor, budget_period')
    .gte('period_anchor', window.anchor)
    .lt('period_anchor', window.endExclusive)
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })

  let cents = BigInt('0')
  const HUNDRED = BigInt('100')
  let count = 0
  for (const raw of (data ?? []) as SpendRow[]) {
    // Defensive: only count rows whose anchor actually falls in the window.
    if (!isWithinWindow(raw.period_anchor, window)) continue
    cents += BigInt(Math.round(Number(raw.amount) * 100))
    count += 1
  }
  const dollars = `${cents / HUNDRED}.${String(cents % HUNDRED).padStart(2, '0')}`
  return ok({ totalDollarsString: dollars, count })
}
