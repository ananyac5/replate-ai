// Fixed budget-period calculation from a PERSISTED period anchor. Pure and
// deterministic (no `now()`), so attribution stays stable over time: a spend
// recorded against an anchor belongs to that fixed window even as the current
// date advances. The window length comes from the engine's periodDays so the
// service and the optimizer agree on what "weekly"/"monthly" means.

import { periodDays } from '../engine/optimizer/index.ts'
import type { BudgetPeriod } from '../engine/optimizer/index.ts'
import { isValidDate } from './validation.ts'

const DAY_MS = 86_400_000

export interface BudgetWindow {
  period: BudgetPeriod
  // Inclusive first day of the window (the persisted anchor), YYYY-MM-DD.
  anchor: string
  // Exclusive end: the first day AFTER the window, YYYY-MM-DD.
  endExclusive: string
  // Inclusive last usable day of the window, YYYY-MM-DD.
  endInclusive: string
  lengthDays: number
}

function toUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d))
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

// Builds the fixed window for a given anchor and period. Throws on a malformed
// anchor: the anchor is server-persisted, so a bad value is a programming error,
// not user input.
export function budgetWindow(anchor: string, period: BudgetPeriod): BudgetWindow {
  if (!isValidDate(anchor)) {
    throw new Error(`budgetWindow: invalid persisted anchor "${anchor}"`)
  }
  const lengthDays = periodDays(period)
  const startMs = toUtc(anchor).getTime()
  const endExclusiveMs = startMs + lengthDays * DAY_MS
  return {
    period,
    anchor,
    lengthDays,
    endExclusive: fromUtc(endExclusiveMs),
    endInclusive: fromUtc(endExclusiveMs - DAY_MS),
  }
}

// Whether a date falls inside the fixed window [anchor, anchor + lengthDays).
export function isWithinWindow(date: string, window: BudgetWindow): boolean {
  if (!isValidDate(date)) return false
  const t = toUtc(date).getTime()
  return t >= toUtc(window.anchor).getTime() && t < toUtc(window.endExclusive).getTime()
}

// The anchor of the fixed window that CONTAINS `reference`, given a known
// origin anchor and period. Walks whole periods forward/backward from the origin
// so every window is exactly `lengthDays` long and windows never overlap. Used
// to derive the current window from a stored origin without calling now() inside
// pure logic (the caller passes the reference date).
export function windowAnchorFor(
  reference: string,
  originAnchor: string,
  period: BudgetPeriod,
): string {
  if (!isValidDate(reference) || !isValidDate(originAnchor)) {
    throw new Error('windowAnchorFor: invalid date')
  }
  const lengthDays = periodDays(period)
  const refMs = toUtc(reference).getTime()
  const originMs = toUtc(originAnchor).getTime()
  const diffDays = Math.floor((refMs - originMs) / DAY_MS)
  const periodsElapsed = Math.floor(diffDays / lengthDays)
  return fromUtc(originMs + periodsElapsed * lengthDays * DAY_MS)
}
