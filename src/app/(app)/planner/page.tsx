import type { Metadata } from 'next'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import styles from '../dashboard/dashboard.module.css'

export const metadata: Metadata = { title: 'Planner · RePlate AI' }

// Placeholder only. The interactive planner (proposal generation, confirmation,
// and replanning) is a later phase; this screen keeps navigation intact and does
// NOT generate or persist any plan.
export default function PlannerPage() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.kicker}>Planner</p>
          <h1 className={styles.title}>Meal planner</h1>
        </div>
      </header>
      <EmptyState
        icon="🧭"
        title="The planner is coming next"
        description="Budget-aware, rescue-first meal planning — generate a plan around what's expiring, review it, and confirm it — arrives in the next phase. Your inventory, budget, and settings here feed it directly. Nothing is generated or saved until then."
      />
    </div>
  )
}
