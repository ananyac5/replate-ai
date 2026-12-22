import { centsToString, dollarsToCents } from '../optimizer/index.ts'
import type { CompletedOutcome } from './types.ts'

export interface SpendAccounting {
  lockedSpendCents: bigint | null       // total when fully known; else null
  lockedSpendKnown: boolean             // false when any relevant amount is unknown
  knownLowerBoundCents: bigint          // sum of the amounts that ARE known, even when total is unknown
  duplicateCompletedSlotIds: Array<string | number>
  warnings: string[]
}

// Strict decimal-dollar string validation: a non-negative amount with at most
// two decimals (consistent with numeric(10,2)). Empty string, sign, or extra
// precision is malformed, not silently coerced.
function parseStrictDollarsString(s: string): bigint | null {
  if (typeof s !== 'string' || !/^\d+(\.\d{1,2})?$/.test(s.trim())) return null
  return dollarsToCents(Number(s.trim()))
}

// Actual spend is scoped to the current budget period's completed outcomes plus
// other actual spend, computed ONLY from actuals (never from planned purchases).
//
// Budget-period boundary: a completed outcome or other-spend amount belongs to
// this accounting iff it falls within the period the caller is replanning. The
// caller is responsible for passing only in-period outcomes (the replanner does
// not reach outside its given inputs); this function sums exactly what it is
// given and never imputes out-of-period spend.
//
// Semantics of null vs "0.00":
//   - actualSpendDollarsString === null        -> UNKNOWN (total becomes unknown)
//   - actualSpendDollarsString === '0.00'      -> a KNOWN zero (contributes 0)
//   - otherActualSpendDollarsString === null   -> UNKNOWN other spend (total unknown)
//   - otherActualSpendDollarsString === '0.00' -> KNOWN zero other spend
// Known amounts are always retained as a lower bound even when the total is unknown.
export function accountActualSpend(
  completedOutcomes: CompletedOutcome[],
  otherActualSpendDollarsString: string | null,
): SpendAccounting {
  const warnings: string[] = []
  const seen = new Set<string>()
  const duplicateCompletedSlotIds: Array<string | number> = []
  let knownLowerBound = BigInt('0')
  let known = true

  for (const o of completedOutcomes) {
    const key = String(o.slotId)
    if (seen.has(key)) {
      duplicateCompletedSlotIds.push(o.slotId)
      warnings.push(`duplicate completed outcome for slot ${key} ignored`)
      continue
    }
    seen.add(key)
    if (o.actualSpendDollarsString === null) {
      known = false
      warnings.push(`completed slot ${key} has unknown actual spend`)
      continue
    }
    const cents = parseStrictDollarsString(o.actualSpendDollarsString)
    if (cents === null) {
      warnings.push(`completed slot ${key} has a malformed actual spend amount; treated as unknown`)
      known = false
      continue
    }
    knownLowerBound += cents // a known '0.00' contributes exactly 0
  }

  // null means UNKNOWN other spend; a known '0.00' means no other spend.
  if (otherActualSpendDollarsString === null) {
    known = false
    warnings.push('other actual spend is unknown')
  } else {
    const cents = parseStrictDollarsString(otherActualSpendDollarsString)
    if (cents === null) {
      warnings.push('otherActualSpend is malformed; treated as unknown')
      known = false
    } else {
      knownLowerBound += cents
    }
  }

  return {
    lockedSpendCents: known ? knownLowerBound : null,
    lockedSpendKnown: known,
    knownLowerBoundCents: knownLowerBound,
    duplicateCompletedSlotIds,
    warnings,
  }
}

export function centsString(cents: bigint): string {
  return centsToString(cents)
}
