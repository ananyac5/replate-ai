import type { Metadata } from 'next'
import Link from 'next/link'
import {
  getAppContext,
  getProfile,
  listInventory,
  actualSpendForWindow,
  getCompletedDates,
  budgetWindow,
  currentPeriodAnchor,
  todayUtc,
  mapping,
} from '../../../lib/app/index.ts'
import { computeUrgencyBatch } from '../../../lib/engine/urgency/index.ts'
import { getServerUser } from '../../../lib/auth/server.ts'
import { isBackendConfigured } from '../../../lib/auth/config.ts'
import { Button } from '../../../components/ui/Button.tsx'
import { Icon } from '../../../components/ui/Icon.tsx'
import { Greeting } from './Greeting.tsx'
import { RecordSpend } from './RecordSpend.tsx'
import { FeaturedMealImage } from './FeaturedMealImage.tsx'
import styles from './dashboard.module.css'

export const metadata: Metadata = { title: 'Dashboard · RePlate AI' }

function money(n: number): string {
  return n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
}
function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}
function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' })
}

interface KitchenNote {
  id: string
  tone: 'urgency' | 'budget' | 'plan' | 'encourage'
  text: string
}

// Dashboard reads ONLY — never generates or persists a plan. All notes and
// figures below derive from real data; nothing is fabricated.
export default async function DashboardPage() {
  const user = await getServerUser()
  const greetingName = user?.name ?? user?.email?.split('@')[0] ?? 'there'

  if (!isBackendConfigured()) {
    return (
      <div className={styles.page}>
        <Greeting name={greetingName} />
        <section className={styles.onboard}>
          <h2 className={`${styles.onboardTitle} displayType`}>Your kitchen, connected soon</h2>
          <p className={styles.onboardText}>Connect the backend to see your budget, what to use first, and your meal plan. Nothing is generated until you add ingredients and set a budget.</p>
        </section>
      </div>
    )
  }

  const ctx = await getAppContext()
  const today = todayUtc()
  const profileRes = ctx ? await getProfile(ctx) : null
  const profile = profileRes && profileRes.ok ? profileRes.data : null

  if (!profile) {
    return (
      <div className={styles.page}>
        <Greeting name={greetingName} />
        <section className={styles.onboard}>
          <span className={styles.onboardIcon} aria-hidden="true"><Icon name="leaf" size={28} /></span>
          <h2 className={`${styles.onboardTitle} displayType`}>Let’s set things up</h2>
          <p className={styles.onboardText}>Set your grocery budget and household in Settings, then add a few ingredients. Your kitchen companion will take it from there — measured data kept clearly separate from projections.</p>
          <div className={styles.ctaRow}>
            <Link href="/settings"><Button leadingIcon={<Icon name="settings" size={18} />}>Set your budget</Button></Link>
            <Link href="/inventory"><Button variant="secondary" leadingIcon={<Icon name="plus" size={18} />}>Add ingredients</Button></Link>
          </div>
        </section>
      </div>
    )
  }

  // Fixed budget-period window and MEASURED spend.
  const anchor = currentPeriodAnchor(profile.budgetPeriod, today)
  const window = budgetWindow(anchor, profile.budgetPeriod)
  const spendRes = ctx ? await actualSpendForWindow(ctx, anchor, profile.budgetPeriod) : null
  const spent = spendRes && spendRes.ok ? Number(spendRes.data.totalDollarsString) : 0
  const budget = profile.budgetAmount
  const remaining = Math.max(0, budget - spent)
  const overBudget = spent > budget
  const usedFraction = budget > 0 ? Math.min(1, spent / budget) : 0

  // Inventory urgency — estimates only.
  const invRes = ctx ? await listInventory(ctx) : null
  const invRows = invRes && invRes.ok ? invRes.data : []
  const urgency = computeUrgencyBatch(invRows.map(mapping.toUrgencyInput), today)
  const nameById = new Map(invRows.map((r) => [r.id, r.name]))
  const attention = urgency.eligible
    .filter((u) => u.score >= 33)
    .slice(0, 4)
    .map((u) => ({ id: u.itemId, name: nameById.get(Number(u.itemId)) ?? 'item', score: u.score, daysLeft: u.daysLeft ?? null }))
  const confirmCount = urgency.requiresConfirmation.length

  // Active plan + featured (next upcoming, not-yet-completed) meal.
  const activePlanRes = ctx ? await ctx.db.from('meal_plans').select('id, version').eq('status', 'active').maybeSingle() : null
  const activePlan = activePlanRes && !activePlanRes.error ? (activePlanRes.data as { id: number; version: number } | null) : null
  let planEntries: Array<{ planDate: string; recipeId: number; title: string }> = []
  let completedDates = new Set<string>()
  if (ctx && activePlan) {
    const er = await ctx.db.from('plan_entries').select('plan_date, recipe_id').eq('plan_id', activePlan.id).order('plan_date', { ascending: true })
    const rr = await ctx.db.from('recipes').select('id, title')
    const titles = new Map<number, string>()
    for (const r of (rr.data ?? []) as Array<{ id: number; title: string }>) titles.set(r.id, r.title)
    planEntries = ((er.data ?? []) as Array<{ plan_date: string; recipe_id: number }>).map((e) => ({ planDate: e.plan_date, recipeId: e.recipe_id, title: titles.get(e.recipe_id) ?? 'Recipe' }))
    const compRes = await getCompletedDates(ctx)
    if (compRes.ok) completedDates = compRes.data
  }
  const upcoming = planEntries.filter((e) => e.planDate >= today && !completedDates.has(e.planDate))
  const featured = upcoming[0] ?? null
  const remainingMeals = planEntries.filter((e) => e.planDate >= today && !completedDates.has(e.planDate)).length
  const cookedCount = planEntries.filter((e) => completedDates.has(e.planDate)).length

  // ---- Little Kitchen Notes: contextual, warm, derived ONLY from real data ----
  const notes: KitchenNote[] = []
  if (attention.length > 0) {
    const top = attention[0]
    const when = top.daysLeft !== null && top.daysLeft <= 0 ? 'today' : top.daysLeft === 1 ? 'tomorrow' : `in about ${top.daysLeft} days`
    notes.push({ id: 'urg', tone: 'urgency', text: `Your ${top.name.toLowerCase()} is best used ${when} — a good one to cook next.` })
  }
  if (confirmCount > 0) {
    notes.push({ id: 'confirm', tone: 'urgency', text: `${confirmCount} ingredient${confirmCount === 1 ? '' : 's'} could use a confirmed expiry date, so we can prioritise ${confirmCount === 1 ? 'it' : 'them'} for you.` })
  }
  if (overBudget) {
    notes.push({ id: 'bud', tone: 'budget', text: `You’re a little over this period’s budget — no worries, cooking from your kitchen helps bring it back.` })
  } else if (budget > 0 && remaining <= budget * 0.15) {
    notes.push({ id: 'bud', tone: 'budget', text: `${money(remaining)} left this period — a good moment to lean on what you already have.` })
  }
  if (activePlan && cookedCount > 0) {
    notes.push({ id: 'cooked', tone: 'encourage', text: `Nice work — ${cookedCount} meal${cookedCount === 1 ? '' : 's'} cooked from this plan so far.` })
  }
  if (!activePlan) {
    notes.push({ id: 'noplan', tone: 'plan', text: `When you’re ready, the planner can build a few meals around what’s in your kitchen.` })
  }

  return (
    <div className={styles.page}>
      <Greeting name={greetingName} />

      {/* Featured meal */}
      <section className={styles.featured} aria-labelledby="featured-h">
        <div className={styles.featuredMedia}>
          <FeaturedMealImage title={featured?.title ?? null} />
        </div>
        <div className={styles.featuredBody}>
          <p className={styles.kicker}>{featured ? 'Up next' : 'This week'}</p>
          {featured ? (
            <>
              <h2 id="featured-h" className={`${styles.featuredTitle} displayType`}>{featured.title}</h2>
              <p className={styles.featuredMeta}>{dayLabel(featured.planDate)} · {remainingMeals} meal{remainingMeals === 1 ? '' : 's'} left in this plan</p>
              <div className={styles.featuredActions}>
                <Link href="/planner"><Button leadingIcon={<Icon name="planner" size={18} />}>Open planner</Button></Link>
              </div>
            </>
          ) : (
            <>
              <h2 id="featured-h" className={`${styles.featuredTitle} displayType`}>{activePlan ? 'All caught up for now' : 'No meal plan yet'}</h2>
              <p className={styles.featuredMeta}>{activePlan ? 'Every upcoming meal is cooked or behind you. Replan any time.' : 'Build one around what’s expiring and your budget — it only takes a moment.'}</p>
              <div className={styles.featuredActions}>
                <Link href="/planner"><Button leadingIcon={<Icon name="planner" size={18} />}>{activePlan ? 'Review plan' : 'Make a plan'}</Button></Link>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Little Kitchen Notes */}
      {notes.length > 0 ? (
        <section className={styles.notes} aria-labelledby="notes-h">
          <div className={styles.notesHead}>
            <span className={styles.notesIcon} aria-hidden="true"><Icon name="note" size={18} /></span>
            <h2 id="notes-h" className={styles.notesTitle}>Little kitchen notes</h2>
          </div>
          <ul className={styles.noteList}>
            {notes.map((n) => (
              <li key={n.id} className={styles.note} data-tone={n.tone}>{n.text}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className={styles.columns}>
        {/* Budget — MEASURED */}
        <section className={styles.panel} aria-labelledby="budget-h">
          <div className={styles.panelHead}>
            <div className={styles.panelHeadMain}>
              <span className={styles.panelIcon} aria-hidden="true"><Icon name="wallet" size={18} /></span>
              <h2 id="budget-h" className={styles.panelTitle}>Budget</h2>
            </div>
            <span className={styles.tag} data-kind="measured">Measured</span>
          </div>
          <div className={styles.budgetRow}>
            <p className={`${styles.bigNum} displayType`}>{money(remaining)}</p>
            <p className={styles.numLabel}>{overBudget ? 'over budget' : 'left'} · {formatDate(window.anchor)}–{formatDate(window.endInclusive)}</p>
          </div>
          <div className={styles.track} role="img" aria-label={`${money(spent)} of ${money(budget)} spent`}>
            <div className={styles.fill} data-over={overBudget} style={{ width: `${Math.round(usedFraction * 100)}%` }} />
          </div>
          <p className={styles.budgetCaption}><strong>{money(spent)}</strong> spent of {money(budget)} — from spending you’ve recorded, not a projection.</p>
          <RecordSpend />
        </section>

        {/* Use soon */}
        <section className={styles.panel} aria-labelledby="soon-h">
          <div className={styles.panelHead}>
            <div className={styles.panelHeadMain}>
              <span className={styles.panelIcon} aria-hidden="true"><Icon name="clock" size={18} /></span>
              <h2 id="soon-h" className={styles.panelTitle}>Use soon</h2>
            </div>
            <span className={styles.tag} data-kind="estimate">Estimate</span>
          </div>
          {attention.length === 0 ? (
            <p className={styles.muted}>{invRows.length === 0 ? 'No ingredients yet — add a few and we’ll flag what to use first.' : 'Nothing urgent right now. Lovely.'}</p>
          ) : (
            <ul className={styles.soonList}>
              {attention.map((a) => {
                const tone = a.score >= 66 ? 'high' : a.score >= 33 ? 'med' : 'low'
                return (
                  <li key={a.id} className={styles.soonItem}>
                    <span className={styles.soonDot} data-tone={tone} aria-hidden="true" />
                    <span className={styles.soonName}>{a.name}</span>
                    <span className={styles.soonMeta} data-tone={tone}>{a.daysLeft !== null ? (a.daysLeft <= 0 ? 'today' : `${a.daysLeft}d`) : '—'}</span>
                  </li>
                )
              })}
            </ul>
          )}
          <Link href="/inventory" className={styles.panelLink}>Open kitchen <Icon name="arrow-right" size={15} /></Link>
        </section>
      </div>

      {/* Quick actions */}
      <section className={styles.quick} aria-label="Quick actions">
        <Link href="/inventory" className={styles.quickBtn}>
          <span className={styles.quickIcon} aria-hidden="true"><Icon name="plus" /></span>
          <span className={styles.quickLabel}>Add groceries</span>
        </Link>
        <Link href="/planner" className={styles.quickBtn}>
          <span className={styles.quickIcon} aria-hidden="true"><Icon name="planner" /></span>
          <span className={styles.quickLabel}>Explore meal plans</span>
        </Link>
      </section>
    </div>
  )
}
