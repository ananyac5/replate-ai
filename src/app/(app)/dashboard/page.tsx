import type { Metadata } from 'next'
import Link from 'next/link'
import {
  getAppContext,
  getProfile,
  listInventory,
  actualSpendForWindow,
  budgetWindow,
  currentPeriodAnchor,
  todayUtc,
  mapping,
} from '../../../lib/app/index.ts'
import { computeUrgencyBatch } from '../../../lib/engine/urgency/index.ts'
import { getServerUser } from '../../../lib/auth/server.ts'
import { isBackendConfigured } from '../../../lib/auth/config.ts'
import { Card, CardHeader } from '../../../components/ui/Card.tsx'
import { Badge } from '../../../components/ui/Badge.tsx'
import { ProgressBar } from '../../../components/ui/ProgressBar.tsx'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import { Button } from '../../../components/ui/Button.tsx'
import { RecordSpend } from './RecordSpend.tsx'
import styles from './dashboard.module.css'

export const metadata: Metadata = { title: 'Dashboard · RePlate AI' }

function money(n: number): string {
  return n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

// Dashboard reads ONLY. It never calls generatePlanProposal/confirm/replan, so it
// never generates or persists a plan.
export default async function DashboardPage() {
  const user = await getServerUser()
  const greetingName = user?.name ?? user?.email?.split('@')[0] ?? 'there'
  const configured = isBackendConfigured()

  if (!configured) {
    return (
      <div className={styles.page}>
        <DashboardHeader name={greetingName} />
        <EmptyState
          title="Backend not connected"
          description="Connect the backend to see your budget, inventory urgency, and meal plan. No data is generated until you add ingredients and set a budget."
        />
      </div>
    )
  }

  const ctx = await getAppContext()
  const today = todayUtc()

  const profileRes = ctx ? await getProfile(ctx) : null
  const profile = profileRes && profileRes.ok ? profileRes.data : null

  // New user with no profile: a focused onboarding empty state, nothing fabricated.
  if (!profile) {
    return (
      <div className={styles.page}>
        <DashboardHeader name={greetingName} />
        <EmptyState
          icon="🌱"
          title="Let's set things up"
          description="Set your grocery budget and household in Settings, then add a few ingredients. Your dashboard will then show what to use first and track spending — with measured data kept separate from projections."
          action={
            <div className={styles.ctaRow}>
              <Link href="/settings"><Button>Set your budget</Button></Link>
              <Link href="/inventory"><Button variant="secondary">Add ingredients</Button></Link>
            </div>
          }
        />
      </div>
    )
  }

  // Fixed budget-period window and MEASURED spend within it.
  const anchor = currentPeriodAnchor(profile.budgetPeriod, today)
  const window = budgetWindow(anchor, profile.budgetPeriod)
  const spendRes = ctx ? await actualSpendForWindow(ctx, anchor, profile.budgetPeriod) : null
  const spent = spendRes && spendRes.ok ? Number(spendRes.data.totalDollarsString) : 0
  const budget = profile.budgetAmount
  const remaining = Math.max(0, budget - spent)
  const overBudget = spent > budget
  const usedFraction = budget > 0 ? spent / budget : 0

  // Inventory urgency (attention items) — estimates only.
  const invRes = ctx ? await listInventory(ctx) : null
  const invRows = invRes && invRes.ok ? invRes.data : []
  const urgency = computeUrgencyBatch(invRows.map(mapping.toUrgencyInput), today)
  const attention = urgency.eligible
    .filter((u) => u.score >= 33)
    .slice(0, 5)
    .map((u) => ({ id: u.itemId, name: invRows.find((r) => r.id === u.itemId)?.name ?? 'item', score: u.score, daysLeft: u.daysLeft ?? null }))
  const confirmCount = urgency.requiresConfirmation.length

  // Active plan summary (read-only).
  const activePlanRes = ctx ? await ctx.db.from('meal_plans').select('id, version, created_at').eq('status', 'active').maybeSingle() : null
  const activePlan = activePlanRes && !activePlanRes.error ? (activePlanRes.data as { id: number; version: number; created_at: string } | null) : null
  let planEntryCount = 0
  if (ctx && activePlan) {
    const entries = await ctx.db.from('plan_entries').select('id').eq('plan_id', activePlan.id)
    planEntryCount = (entries.data ?? []).length
  }

  const periodLabel = profile.budgetPeriod === 'weekly' ? 'this week' : 'this 28-day period'

  return (
    <div className={styles.page}>
      <DashboardHeader name={greetingName} />

      <div className={styles.grid}>
        {/* Budget — MEASURED */}
        <Card className={styles.budgetCard}>
          <CardHeader
            title="Budget"
            subtitle={`${formatDate(window.anchor)} – ${formatDate(window.endInclusive)}`}
            action={<Badge tone={overBudget ? 'danger' : 'sage'}>Measured</Badge>}
          />
          <div className={styles.budgetNumbers}>
            <div>
              <p className={styles.bigNum}>{money(remaining)}</p>
              <p className={styles.numLabel}>{overBudget ? 'over budget' : 'remaining'}</p>
            </div>
            <div className={styles.budgetSplit}>
              <span><strong>{money(spent)}</strong> spent</span>
              <span className={styles.faint}>of {money(budget)} {periodLabel}</span>
            </div>
          </div>
          <ProgressBar
            value={usedFraction}
            tone={overBudget ? 'danger' : usedFraction > 0.8 ? 'amber' : 'sage'}
            label="Grocery spending this period"
            valueText={`${money(spent)} of ${money(budget)} spent`}
          />
          <p className={styles.measuredNote}>
            From grocery spending you’ve recorded. Not a projection.
          </p>
          <RecordSpend />
        </Card>

        {/* Use soon — urgency (ESTIMATE) */}
        <Card>
          <CardHeader
            title="Use soon"
            subtitle="Based on time to expiry, perishability, and storage"
            action={<Badge tone="amber">Estimate</Badge>}
          />
          {attention.length === 0 ? (
            <p className={styles.muted}>
              {invRows.length === 0
                ? 'No ingredients yet. Add some to see what to use first.'
                : 'Nothing urgent right now.'}
              {confirmCount > 0 ? <> {confirmCount} item{confirmCount === 1 ? '' : 's'} need a confirmed expiry date.</> : null}
            </p>
          ) : (
            <ul className={styles.attentionList}>
              {attention.map((a) => (
                <li key={a.id} className={styles.attentionItem}>
                  <span className={styles.attentionName}>{a.name}</span>
                  <span className={styles.attentionMeta}>
                    {a.daysLeft !== null ? (a.daysLeft <= 0 ? 'due today' : `${a.daysLeft}d`) : '—'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.cardFoot}>
            <Link href="/inventory" className={styles.cardLink}>Open inventory →</Link>
          </div>
        </Card>

        {/* Active plan summary (read-only) */}
        <Card>
          <CardHeader title="Meal plan" subtitle="Rescue-first, budget-aware" action={activePlan ? <Badge tone="forest">Active</Badge> : undefined} />
          {activePlan ? (
            <div className={styles.planSummary}>
              <p className={styles.planLine}><strong>{planEntryCount}</strong> {planEntryCount === 1 ? 'meal' : 'meals'} planned</p>
              <p className={styles.faint}>Version {activePlan.version}</p>
              <div className={styles.cardFoot}>
                <Link href="/planner" className={styles.cardLink}>View planner →</Link>
              </div>
            </div>
          ) : (
            <div className={styles.planEmpty}>
              <p className={styles.muted}>No active plan yet. Build one around what’s expiring and your budget.</p>
              <Link href="/planner"><Button variant="secondary" size="sm">Go to planner</Button></Link>
            </div>
          )}
        </Card>
      </div>

      <div className={styles.quickActions}>
        <Link href="/inventory"><Button variant="secondary">Manage inventory</Button></Link>
        <Link href="/planner"><Button variant="secondary">Open planner</Button></Link>
      </div>
    </div>
  )
}

function DashboardHeader({ name }: { name: string }) {
  return (
    <header className={styles.header}>
      <div>
        <p className={styles.kicker}>Dashboard</p>
        <h1 className={styles.title}>Hi {name}</h1>
      </div>
    </header>
  )
}
