import type { DietaryCompatibility } from './types.ts'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function parseUtcDate(value: string): Date | null {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const utc = new Date(Date.UTC(y, m - 1, d))
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m - 1 || utc.getUTCDate() !== d) {
    return null
  }
  return utc
}

// A batch is allocatable to a slot only if it does not expire before the slot
// date. expiresOn is the last usable day, so expiry on the slot date is allowed.
export function freshForSlot(expiresOn: string, slotDate: string): boolean {
  const e = parseUtcDate(expiresOn)
  const s = parseUtcDate(slotDate)
  if (e === null || s === null) return false
  return e.getTime() >= s.getTime()
}

// Conservative dietary classification. Never asserts allergy safety: an
// 'unknown' recipe is neither claimed safe nor silently excluded; the caller
// decides, and the optimizer flags it for confirmation rather than verifying.
export function dietaryCompatibility(
  constraints: string[],
  conflictsWith: string[] | undefined,
  compatibleWith: string[] | undefined,
): DietaryCompatibility {
  if (constraints.length === 0) return 'compatible'
  const conflicts = new Set((conflictsWith ?? []).map((t) => t.trim().toLowerCase()))
  for (const c of constraints) {
    if (conflicts.has(c.trim().toLowerCase())) return 'conflicting'
  }
  const declared = new Set((compatibleWith ?? []).map((t) => t.trim().toLowerCase()))
  const allDeclared = constraints.every((c) => declared.has(c.trim().toLowerCase()))
  return allDeclared ? 'compatible' : 'unknown'
}

// Horizon validation: a weekly budget covers 7 days, monthly 28 (4 weeks). A
// plan horizon beyond the period is rejected rather than silently stretched.
export function periodDays(period: 'weekly' | 'monthly'): number {
  return period === 'weekly' ? 7 : 28
}
