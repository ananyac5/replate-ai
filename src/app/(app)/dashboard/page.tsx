import type { Metadata } from 'next'
import { Card, CardHeader } from '../../../components/ui/Card.tsx'
import { Badge } from '../../../components/ui/Badge.tsx'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import { getServerUser } from '../../../lib/auth/server.ts'
import styles from './dashboard.module.css'

export const metadata: Metadata = {
  title: 'Dashboard · RePlate AI',
}

// Minimal protected placeholder. Reads only the signed-in identity; performs no
// inventory/plan generation or persistence (Phase 4.5+ connects real data).
export default async function DashboardPage() {
  const user = await getServerUser()
  const greetingName = user?.name ?? user?.email?.split('@')[0] ?? 'there'

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.kicker}>Dashboard</p>
          <h1 className={styles.title}>Hi {greetingName} 👋</h1>
        </div>
        <Badge tone="sage" dot>Signed in</Badge>
      </header>

      <div className={styles.grid}>
        <Card tone="mint">
          <CardHeader title="Your kitchen" subtitle="Inventory and urgency" />
          <p className={styles.muted}>Add ingredients and see what to use first. Coming online in the next phase.</p>
        </Card>
        <Card tone="mint">
          <CardHeader title="Budget" subtitle="This week" />
          <p className={styles.muted}>Track grocery spend against your weekly budget.</p>
        </Card>
        <Card tone="mint">
          <CardHeader title="This week's plan" subtitle="Rescue-first meals" />
          <p className={styles.muted}>Budget-aware meals built around what expires first.</p>
        </Card>
      </div>

      <EmptyState
        icon="🍽️"
        title="Your plan will appear here"
        description="Once inventory, budget, and planning are connected, this dashboard shows urgency, budget status, meal recommendations, and food-rescue insights — with projected estimates kept clearly separate from measured outcomes."
      />
    </div>
  )
}
