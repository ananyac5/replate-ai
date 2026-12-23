'use server'

// Planner server actions. Every action authenticates via getAppContext() and
// delegates to the server-only services (which validate inputs and enforce RLS).
// Server-only services, the Data-API client, and the session JWT never reach the
// browser. Actions return small serializable results for the client components.

import { revalidatePath } from 'next/cache'
import {
  getAppContext,
  getProfile,
  generatePlanProposal,
  confirmPlan,
  replanActivePlan,
  acceptReplan,
  completeMeal,
  ensureStarterRecipes,
  starterPriceBook,
  currentPeriodAnchor,
  budgetWindow,
  todayUtc,
  type ServiceError,
  type GenerateOptions,
  type PlanProposal,
  type ReplanProposal,
} from '../../../lib/app/index.ts'

export interface ActionResult<T = undefined> {
  ok: boolean
  data?: T
  error?: ServiceError
}

function unauth<T = undefined>(): ActionResult<T> {
  return { ok: false, error: { code: 'unauthenticated', message: 'Please sign in again.' } }
}

// Build the planning slots for the current fixed budget-period window: one slot
// per day from today, within [anchor, anchor+length), capped so even a 28-day
// "monthly" period yields a practical horizon. Past days are never generated.
async function windowSlots(period: 'weekly' | 'monthly', today: string): Promise<{ slots: GenerateOptions['slots']; anchor: string }> {
  const anchor = currentPeriodAnchor(period, today)
  const w = budgetWindow(anchor, period)
  const DAY = 86_400_000
  const toUtc = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd) }
  const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const startMs = Math.max(toUtc(today), toUtc(w.anchor))
  const endMs = toUtc(w.endExclusive)
  const maxDays = Math.min(7, Math.round((endMs - startMs) / DAY))
  const slots: GenerateOptions['slots'] = []
  for (let i = 0; i < maxDays; i++) {
    const d = fromUtc(startMs + i * DAY)
    slots.push({ slotId: d, date: d })
  }
  return { slots, anchor }
}

async function planGenerateOptions(ctx: NonNullable<Awaited<ReturnType<typeof getAppContext>>>): Promise<{ options: GenerateOptions; error?: ServiceError }> {
  const profile = await getProfile(ctx)
  if (!profile.ok) return { options: { slots: [], referenceDate: todayUtc() }, error: profile.error }
  if (!profile.data) return { options: { slots: [], referenceDate: todayUtc() }, error: { code: 'not_found', message: 'Set your budget in Settings first.' } }
  const today = todayUtc()
  const { slots, anchor } = await windowSlots(profile.data.budgetPeriod, today)
  return {
    options: {
      slots,
      referenceDate: today,
      periodAnchor: anchor,
      priceBook: starterPriceBook(),
    },
  }
}

export async function seedStarterRecipesAction(): Promise<ActionResult<{ inserted: number; alreadySeeded: boolean }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await ensureStarterRecipes(ctx)
  if (res.ok) revalidatePath('/planner')
  return res.ok ? { ok: true, data: res.data } : { ok: false, error: res.error }
}

export async function generatePlanAction(): Promise<ActionResult<PlanProposal & { options: GenerateOptions }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const { options, error } = await planGenerateOptions(ctx)
  if (error) return { ok: false, error }
  const res = await generatePlanProposal(ctx, options)
  if (!res.ok) return { ok: false, error: res.error }
  // Return the options too so confirmation can regenerate-and-match server-side.
  return { ok: true, data: { ...res.data, options } }
}

export async function confirmPlanAction(input: {
  planId: number
  expectedVersion: number
  generateOptions: GenerateOptions
  entries: Array<{ planDate: string; recipeId: number; urgencyScore: number; projectedSavings?: number }>
  basis: PlanProposal['basis']
}): Promise<ActionResult<{ planId: number; version: number; entryCount: number }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await confirmPlan(ctx, input)
  if (res.ok) { revalidatePath('/planner'); revalidatePath('/dashboard') }
  return res.ok ? { ok: true, data: res.data } : { ok: false, error: res.error }
}

// Creates the draft plan row the confirmation will activate, then returns it so
// the client can confirm it. Separate from generate so generation stays
// read-only (no plan row is created just by previewing a proposal).
export async function createDraftPlanAction(budgetCap: number): Promise<ActionResult<{ planId: number; version: number }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  // Next version = max(version)+1 for this owner (1 if none).
  const maxRes = await ctx.db.from('meal_plans').select('version').order('version', { ascending: false }).limit(1).maybeSingle()
  if (maxRes.error) return { ok: false, error: { code: 'backend', message: 'Could not read plan versions.' } }
  const version = maxRes.data ? (maxRes.data as { version: number }).version + 1 : 1
  const ins = await ctx.db.from('meal_plans').insert({ version, status: 'stale', budget_cap: budgetCap, trigger_reason: 'initial' }).select('id, version').single()
  if (ins.error) return { ok: false, error: { code: 'backend', message: 'Could not create the plan draft.' } }
  return { ok: true, data: { planId: (ins.data as { id: number }).id, version: (ins.data as { version: number }).version } }
}

// Completing a meal records durable completion AND its CONSUMPTION atomically and
// idempotently via complete_meal (repeated/concurrent completion deducts exactly
// once). It deliberately records NO grocery spending: spending is tracked
// independently of meal completion.
export async function completeMealAction(input: {
  planId: number
  planDate: string
  recipeId: number
  consumptions: Array<{ itemId: number; quantity: number; unit: string }>
}): Promise<ActionResult<{ alreadyCompleted: boolean; eventsRecorded: number }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const res = await completeMeal(ctx, input)
  if (res.ok) { revalidatePath('/planner'); revalidatePath('/dashboard'); revalidatePath('/inventory') }
  return res.ok ? { ok: true, data: { alreadyCompleted: res.data.alreadyCompleted, eventsRecorded: res.data.eventsRecorded } } : { ok: false, error: res.error }
}

export async function replanPreviewAction(skipSlotId?: string): Promise<ActionResult<{ result: ReplanProposal['result']; recipes: Record<number, { recipeId: number; title: string }> }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const profile = await getProfile(ctx)
  if (!profile.ok || !profile.data) return { ok: false, error: { code: 'not_found', message: 'Set your budget first.' } }
  const today = todayUtc()
  const anchor = currentPeriodAnchor(profile.data.budgetPeriod, today)
  const events = skipSlotId
    ? [{ kind: 'mealSkipped' as const, eventId: `skip-${skipSlotId}-${Date.now()}`, occurredAt: new Date().toISOString(), slotId: skipSlotId }]
    : []
  const res = await replanActivePlan(ctx, { referenceDate: today, periodAnchor: anchor, priceBook: starterPriceBook(), events })
  if (!res.ok) return { ok: false, error: res.error }
  // Recipe titles for the diff display (ids come from the engine result).
  const rr = await ctx.db.from('recipes').select('id, title')
  const recipes: Record<number, { recipeId: number; title: string }> = {}
  for (const r of (rr.data ?? []) as Array<{ id: number; title: string }>) recipes[r.id] = { recipeId: r.id, title: r.title }
  return { ok: true, data: { result: res.data.result, recipes } }
}

export async function acceptReplanAction(expectedActiveVersion: number, skipSlotId?: string): Promise<ActionResult<{ planId: number; version: number; entryCount: number }>> {
  const ctx = await getAppContext()
  if (!ctx) return unauth()
  const profile = await getProfile(ctx)
  if (!profile.ok || !profile.data) return { ok: false, error: { code: 'not_found', message: 'Set your budget first.' } }
  const today = todayUtc()
  const anchor = currentPeriodAnchor(profile.data.budgetPeriod, today)
  const events = skipSlotId
    ? [{ kind: 'mealSkipped' as const, eventId: `skip-${skipSlotId}-${Date.now()}`, occurredAt: new Date().toISOString(), slotId: skipSlotId }]
    : []
  const res = await acceptReplan(ctx, { referenceDate: today, periodAnchor: anchor, priceBook: starterPriceBook(), events }, expectedActiveVersion)
  if (res.ok) { revalidatePath('/planner'); revalidatePath('/dashboard') }
  return res.ok
    ? { ok: true, data: { planId: res.data.planId, version: res.data.snapshotVersion, entryCount: res.data.entryCount } }
    : { ok: false, error: res.error }
}
