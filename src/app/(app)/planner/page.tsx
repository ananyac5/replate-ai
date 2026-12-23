import type { Metadata } from 'next'
import Link from 'next/link'
import {
  getAppContext,
  getProfile,
  listInventory,
  getCompletedDates,
  budgetWindow,
  currentPeriodAnchor,
  todayUtc,
} from '../../../lib/app/index.ts'
import { isBackendConfigured } from '../../../lib/auth/config.ts'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import { Button } from '../../../components/ui/Button.tsx'
import { PlannerClient, type PlannerState } from './PlannerClient.tsx'
import styles from './planner.module.css'

export const metadata: Metadata = { title: 'Planner · RePlate AI' }

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

// Server component: reads state and decides which planner view to render. It
// NEVER generates or persists a plan — generation happens only via an explicit
// action from the client.
export default async function PlannerPage() {
  if (!isBackendConfigured()) {
    return (
      <div className={styles.page}>
        <Header />
        <EmptyState title="Backend not connected" description="Connect the backend to plan budget-aware, rescue-first meals." />
      </div>
    )
  }

  const ctx = await getAppContext()
  const profileRes = ctx ? await getProfile(ctx) : null
  const profile = profileRes && profileRes.ok ? profileRes.data : null

  if (!profile) {
    return (
      <div className={styles.page}>
        <Header />
        <EmptyState
          icon="🌱"
          title="Set your budget first"
          description="The planner builds meals around your budget, household, and what's expiring. Set those in Settings to begin."
          action={<Link href="/settings"><Button>Go to settings</Button></Link>}
        />
      </div>
    )
  }

  // Count recipes and inventory (read-only).
  const recipeCount = ctx ? ((await ctx.db.from('recipes').select('id').is('deleted_at', null)).data ?? []).length : 0
  const invRes = ctx ? await listInventory(ctx) : null
  const inventoryCount = invRes && invRes.ok ? invRes.data.length : 0

  // Active plan + its entries (read-only).
  const activeRes = ctx ? await ctx.db.from('meal_plans').select('id, version, created_at').eq('status', 'active').maybeSingle() : null
  const active = activeRes && !activeRes.error ? (activeRes.data as { id: number; version: number; created_at: string } | null) : null
  let activeEntries: PlannerState['activeEntries'] = []
  if (ctx && active) {
    const er = await ctx.db.from('plan_entries').select('id, plan_date, recipe_id, urgency_score').eq('plan_id', active.id).order('plan_date', { ascending: true })
    const recipeTitles = new Map<number, string>()
    const rr = await ctx.db.from('recipes').select('id, title')
    for (const r of (rr.data ?? []) as Array<{ id: number; title: string }>) recipeTitles.set(r.id, r.title)
    activeEntries = ((er.data ?? []) as Array<{ id: number; plan_date: string; recipe_id: number; urgency_score: number }>).map((e) => ({
      id: e.id,
      planDate: e.plan_date,
      recipeId: e.recipe_id,
      recipeTitle: recipeTitles.get(e.recipe_id) ?? 'Recipe',
      urgencyScore: Number(e.urgency_score),
    }))
  }

  const anchor = currentPeriodAnchor(profile.budgetPeriod, todayUtc())
  const window = budgetWindow(anchor, profile.budgetPeriod)

  const inventory = invRes && invRes.ok
    ? invRes.data.map((r) => ({ id: r.id, name: r.name, quantity: Number(r.quantity), unit: r.unit }))
    : []

  const completedRes = ctx ? await getCompletedDates(ctx) : null
  const completedDates = completedRes && completedRes.ok ? [...completedRes.data] : []

  const state: PlannerState = {
    budgetPeriod: profile.budgetPeriod,
    budgetAmount: profile.budgetAmount,
    periodStart: window.anchor,
    periodEnd: window.endInclusive,
    recipeCount,
    inventoryCount,
    inventory,
    completedDates,
    active: active ? { planId: active.id, version: active.version } : null,
    activeEntries,
  }

  return (
    <div className={styles.page}>
      <Header />
      <p className={styles.periodNote}>
        Planning for your {profile.budgetPeriod === 'weekly' ? 'weekly' : '28-day'} budget period:{' '}
        <strong>{formatDate(window.anchor)} – {formatDate(window.endInclusive)}</strong>
      </p>
      <PlannerClient state={state} />
    </div>
  )
}

function Header() {
  return (
    <header className={styles.header}>
      <div>
        <p className={styles.kicker}>Planner</p>
        <h1 className={styles.title}>Meal planner</h1>
      </div>
    </header>
  )
}
