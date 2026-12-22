import type { Metadata } from 'next'
import {
  getAppContext,
  getProfile,
  budgetWindow,
  currentPeriodAnchor,
  todayUtc,
} from '../../../lib/app/index.ts'
import { isBackendConfigured } from '../../../lib/auth/config.ts'
import { SettingsForm } from './SettingsForm.tsx'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import styles from './settings.module.css'

export const metadata: Metadata = { title: 'Settings · RePlate AI' }

export default async function SettingsPage() {
  const configured = isBackendConfigured()
  if (!configured) {
    return (
      <div className={styles.page}>
        <header className={styles.header}>
          <p className={styles.kicker}>Settings</p>
          <h1 className={styles.title}>Preferences</h1>
        </header>
        <EmptyState
          title="Backend not connected"
          description="Connect the backend to load and save your budget, household, and dietary preferences."
        />
      </div>
    )
  }

  const ctx = await getAppContext()
  const profileRes = ctx ? await getProfile(ctx) : null
  const profile = profileRes && profileRes.ok ? profileRes.data : null

  // Current fixed budget-period boundaries, derived from the saved period.
  const today = todayUtc()
  const period = profile?.budgetPeriod ?? 'weekly'
  const anchor = currentPeriodAnchor(period, today)
  const window = budgetWindow(anchor, period)

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <p className={styles.kicker}>Settings</p>
        <h1 className={styles.title}>Preferences</h1>
        <p className={styles.lede}>
          Your budget and household shape every meal recommendation. Dietary preferences are
          matched conservatively and are never treated as allergy-safety guarantees.
        </p>
      </header>

      <SettingsForm
        initial={{
          budgetAmount: profile?.budgetAmount ?? null,
          budgetPeriod: profile?.budgetPeriod ?? 'weekly',
          householdSize: profile?.householdSize ?? 1,
          dietaryConstraints: profile?.dietaryConstraints ?? [],
        }}
        currentPeriod={{
          period,
          start: window.anchor,
          endInclusive: window.endInclusive,
          lengthDays: window.lengthDays,
          hasProfile: profile !== null,
        }}
      />
    </div>
  )
}
