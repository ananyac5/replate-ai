'use server'

// Server actions for the authenticated screens. Every action authenticates via
// getAppContext() (session cookie) and delegates to the server-only services,
// which validate inputs and enforce owner-scoped RLS. Nothing here runs in the
// browser: the services, the Data-API client, and the session JWT stay on the
// server. Actions return a small serializable result for the client forms.

import { revalidatePath } from 'next/cache'
import {
  getAppContext,
  upsertProfile,
  createInventoryItem,
  updateInventoryMetadata,
  removeInventoryItem,
  recordConsumption,
  recordGrocerySpend,
  currentPeriodAnchor,
  todayUtc,
  type ServiceError,
} from '../../lib/app/index.ts'

export interface ActionResult {
  ok: boolean
  error?: ServiceError
}

function unauth(): ActionResult {
  return { ok: false, error: { code: 'unauthenticated', message: 'Please sign in again.' } }
}

function toResult<T>(r: { ok: true; data: T } | { ok: false; error: ServiceError }): ActionResult {
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}

// ---- Settings: profile preferences ----
export async function saveProfileAction(input: {
  budgetAmount: number
  budgetPeriod: string
  householdSize: number
  dietaryConstraints: string[]
}): Promise<ActionResult> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await upsertProfile(ctx, input)
  if (res.ok) {
    revalidatePath('/settings')
    revalidatePath('/dashboard')
  }
  return toResult(res)
}

// ---- Inventory: create ----
export async function createInventoryAction(input: {
  name: string
  quantity: number
  unit: string
  cost?: number
  purchasedAt?: string | null
  expiresOn?: string | null
  storage?: string
  perishabilityHint?: number
}): Promise<ActionResult> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await createInventoryItem(ctx, input)
  if (res.ok) {
    revalidatePath('/inventory')
    revalidatePath('/dashboard')
  }
  return toResult(res)
}

// ---- Inventory: edit permitted (metadata) fields ----
export async function updateInventoryAction(
  id: number,
  input: {
    name?: string
    cost?: number
    purchasedAt?: string | null
    expiresOn?: string | null
    storage?: string
    perishabilityHint?: number
  },
): Promise<ActionResult> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await updateInventoryMetadata(ctx, id, input)
  if (res.ok) {
    revalidatePath('/inventory')
    revalidatePath('/dashboard')
  }
  return toResult(res)
}

// ---- Inventory: remove ----
export async function removeInventoryAction(id: number): Promise<ActionResult> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await removeInventoryItem(ctx, id)
  if (res.ok) {
    revalidatePath('/inventory')
    revalidatePath('/dashboard')
  }
  return toResult(res)
}

// ---- Inventory: record consumption (the only quantity write path) ----
export async function recordConsumptionAction(input: {
  itemId: number
  eventType: 'used' | 'expired' | 'discarded'
  quantity: number
  unit: string
  value?: number | null
  note?: string | null
}): Promise<ActionResult> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await recordConsumption(ctx, input)
  if (res.ok) {
    revalidatePath('/inventory')
    revalidatePath('/dashboard')
  }
  return toResult(res)
}

// ---- Dashboard: record actual grocery spend for the current fixed period ----
export async function recordSpendAction(input: {
  amount: number
  note?: string | null
}): Promise<ActionResult> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  // Resolve the fixed period from the user's profile; attribute spend to the
  // current period anchor (server-derived, never client-supplied).
  const today = todayUtc()
  // We need the budget period; read it from the profile via a lightweight query.
  const profile = await ctx.db.from('profiles').select('budget_period').maybeSingle()
  if (profile.error) return { ok: false, error: { code: 'backend', message: 'Could not read your profile.' } }
  const period = profile.data ? (profile.data as { budget_period: 'weekly' | 'monthly' }).budget_period : null
  if (!period) return { ok: false, error: { code: 'not_found', message: 'Set your budget in Settings first.' } }
  const anchor = currentPeriodAnchor(period, today)
  const res = await recordGrocerySpend(ctx, {
    amount: input.amount,
    budgetPeriod: period,
    periodAnchor: anchor,
    note: input.note ?? null,
  })
  if (res.ok) {
    revalidatePath('/dashboard')
  }
  return toResult(res)
}
