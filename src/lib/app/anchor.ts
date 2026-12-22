// Fixed budget-period anchor derivation for the MVP, with NO new schema.
//
// The schema stores no per-user period anchor, and the engine's budget period is
// a FIXED-LENGTH window (weekly = 7 days, monthly = 28 days — see the engine's
// periodDays), not a calendar month. Rather than add a column, the current
// window's anchor is derived deterministically from a fixed project origin and
// the caller-supplied reference date via the pure windowAnchorFor helper, so the
// same reference date always maps to the same anchor. The reference date is
// passed in by the server (today, UTC) — never computed inside pure logic.
//
// ORIGIN is a fixed Monday (ISO weekday 1) at a round calendar point, so weekly
// windows start on Mondays and the 28-day "monthly" windows tile forward from a
// stable point. It is a constant, not "now()", so attribution is stable.

import { windowAnchorFor } from './period.ts'
import type { BudgetPeriod } from '../engine/optimizer/index.ts'

// 2024-01-01 is a Monday (ISO 8601 week start), a stable origin for both cadences.
export const PERIOD_ORIGIN = '2024-01-01'

// Today's date in UTC as YYYY-MM-DD. Call from server code only; the pure
// anchor math takes this as an explicit reference date.
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10)
}

// The anchor of the fixed window that contains `reference` for the given period.
export function currentPeriodAnchor(period: BudgetPeriod, reference: string): string {
  return windowAnchorFor(reference, PERIOD_ORIGIN, period)
}
