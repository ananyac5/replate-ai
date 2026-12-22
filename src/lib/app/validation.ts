// Server-side validation of mutation inputs. Pure (no SDK, no server-only), so
// it is unit-testable in isolation. Every service that writes must pass its
// inputs through these before touching the Data API; the database CHECK
// constraints and hardened RPCs are the backstop, not the first line.

import type { BudgetPeriod } from '../engine/optimizer/index.ts'

export const CANONICAL_UNITS = [
  'g', 'kg', 'ml', 'l', 'tsp', 'tbsp', 'cup', 'piece', 'slice', 'can', 'bunch', 'oz', 'lb',
] as const
export type CanonicalUnit = (typeof CANONICAL_UNITS)[number]

export const STORAGES = ['pantry', 'refrigerator', 'freezer'] as const
export type StorageKind = (typeof STORAGES)[number]

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function isCanonicalUnit(u: unknown): u is CanonicalUnit {
  return typeof u === 'string' && (CANONICAL_UNITS as readonly string[]).includes(u)
}

export function isBudgetPeriod(p: unknown): p is BudgetPeriod {
  return p === 'weekly' || p === 'monthly'
}

export function isStorage(s: unknown): s is StorageKind {
  return typeof s === 'string' && (STORAGES as readonly string[]).includes(s)
}

// A calendar date that actually exists (rejects 2027-02-31).
export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const utc = new Date(Date.UTC(y, m - 1, d))
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d
}

// A finite number with at most `scale` decimal places and within an optional range.
export function isDecimal(
  value: unknown,
  scale: number,
  opts?: { min?: number; max?: number },
): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (opts?.min !== undefined && value < opts.min) return false
  if (opts?.max !== undefined && value > opts.max) return false
  return Number(value.toFixed(scale)) === value
}

export function isInteger(value: unknown, opts?: { min?: number; max?: number }): value is number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return false
  if (opts?.min !== undefined && value < opts.min) return false
  if (opts?.max !== undefined && value > opts.max) return false
  return true
}

// Dietary constraints: an array of non-empty, trimmed, lowercase tag strings,
// de-duplicated. Returns the normalized array or null when malformed.
export function normalizeDietaryConstraints(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  const seen = new Set<string>()
  for (const t of value) {
    if (typeof t !== 'string') return null
    const norm = t.trim().toLowerCase()
    if (norm.length === 0) return null
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  return out
}

// ---- Composite validators returning a field->message map (empty = valid) ----

export interface ProfileUpdateInput {
  budgetAmount: number
  budgetPeriod: string
  householdSize: number
  dietaryConstraints: unknown
}

export function validateProfileUpdate(input: ProfileUpdateInput): {
  errors: Record<string, string>
  dietary: string[]
} {
  const errors: Record<string, string> = {}
  if (!isDecimal(input.budgetAmount, 2, { min: 0 })) {
    errors.budgetAmount = 'budget must be a non-negative amount with at most two decimals'
  }
  if (!isBudgetPeriod(input.budgetPeriod)) {
    errors.budgetPeriod = 'budget period must be weekly or monthly'
  }
  if (!isInteger(input.householdSize, { min: 1 })) {
    errors.householdSize = 'household size must be a whole number of at least 1'
  }
  const dietary = normalizeDietaryConstraints(input.dietaryConstraints)
  if (dietary === null) {
    errors.dietaryConstraints = 'dietary constraints must be an array of non-empty tags'
  }
  return { errors, dietary: dietary ?? [] }
}

export interface InventoryItemInput {
  name: string
  quantity: number
  unit: string
  cost?: number
  purchasedAt?: string | null
  expiresOn?: string | null
  storage?: string
  perishabilityHint?: number
}

export function validateInventoryItem(input: InventoryItemInput): Record<string, string> {
  const errors: Record<string, string> = {}
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    errors.name = 'name is required'
  }
  // quantity may reach zero (a fully consumed item stays as a row)
  if (!isDecimal(input.quantity, 3, { min: 0 })) {
    errors.quantity = 'quantity must be a non-negative number with at most three decimals'
  }
  if (!isCanonicalUnit(input.unit)) {
    errors.unit = 'unit must be one of the canonical units'
  }
  if (input.cost !== undefined && !isDecimal(input.cost, 2, { min: 0 })) {
    errors.cost = 'cost must be a non-negative amount with at most two decimals'
  }
  if (input.purchasedAt != null && !isValidDate(input.purchasedAt)) {
    errors.purchasedAt = 'purchasedAt must be a valid YYYY-MM-DD date'
  }
  if (input.expiresOn != null && !isValidDate(input.expiresOn)) {
    errors.expiresOn = 'expiresOn must be a valid YYYY-MM-DD date'
  }
  if (
    input.purchasedAt != null && input.expiresOn != null &&
    isValidDate(input.purchasedAt) && isValidDate(input.expiresOn) &&
    input.expiresOn < input.purchasedAt
  ) {
    errors.expiresOn = 'expiry must not precede purchase'
  }
  if (input.storage !== undefined && !isStorage(input.storage)) {
    errors.storage = 'storage must be pantry, refrigerator, or freezer'
  }
  if (input.perishabilityHint !== undefined && !isInteger(input.perishabilityHint, { min: 0, max: 3 })) {
    errors.perishabilityHint = 'perishability hint must be an integer 0..3'
  }
  return errors
}
