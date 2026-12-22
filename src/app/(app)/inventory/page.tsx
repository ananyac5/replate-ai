import type { Metadata } from 'next'
import {
  getAppContext,
  listInventory,
  todayUtc,
  mapping,
} from '../../../lib/app/index.ts'
import { computeUrgencyBatch } from '../../../lib/engine/urgency/index.ts'
import { isBackendConfigured } from '../../../lib/auth/config.ts'
import { InventoryClient, type InventoryView } from './InventoryClient.tsx'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import styles from './inventory.module.css'

export const metadata: Metadata = { title: 'Inventory · RePlate AI' }

export default async function InventoryPage() {
  if (!isBackendConfigured()) {
    return (
      <div className={styles.page}>
        <header className={styles.header}>
          <p className={styles.kicker}>Inventory</p>
          <h1 className={styles.title}>Your kitchen</h1>
        </header>
        <EmptyState
          title="Backend not connected"
          description="Connect the backend to track real ingredients, quantities, and expiry."
        />
      </div>
    )
  }

  const ctx = await getAppContext()
  const listRes = ctx ? await listInventory(ctx) : null
  const rows = listRes && listRes.ok ? listRes.data : []

  const today = todayUtc()
  // Urgency projection for each item, from the existing engine. These are
  // estimates for prioritisation, not food-safety guarantees.
  const urgency = computeUrgencyBatch(rows.map(mapping.toUrgencyInput), today)
  const scoreById = new Map<string | number, { score: number; status: InventoryView['status']; daysLeft: number | null }>()
  for (const r of urgency.eligible) scoreById.set(r.itemId, { score: r.score, status: 'eligible', daysLeft: r.daysLeft ?? null })
  for (const r of urgency.requiresConfirmation) scoreById.set(r.itemId, { score: r.score, status: 'confirm', daysLeft: r.daysLeft ?? null })
  for (const r of urgency.excluded) scoreById.set(r.itemId, { score: r.score, status: r.expired ? 'expired' : 'excluded', daysLeft: r.daysLeft ?? null })

  const items: InventoryView[] = rows.map((r) => {
    const u = scoreById.get(r.id) ?? { score: 0, status: 'excluded' as const, daysLeft: null }
    return {
      id: r.id,
      name: r.name,
      quantity: Number(r.quantity),
      unit: r.unit,
      cost: Number(r.cost),
      purchasedAt: r.purchased_at,
      expiresOn: r.expires_on,
      storage: r.storage,
      perishabilityHint: r.perishability_hint,
      urgencyScore: u.score,
      status: u.status,
      daysLeft: u.daysLeft,
    }
  })

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <p className={styles.kicker}>Inventory</p>
        <h1 className={styles.title}>Your kitchen</h1>
        <p className={styles.lede}>
          Track what you have and what to use first. Urgency is an estimate from time to expiry,
          perishability, and storage — it is not a food-safety guarantee.
        </p>
      </header>

      <InventoryClient items={items} referenceDate={today} />
    </div>
  )
}
