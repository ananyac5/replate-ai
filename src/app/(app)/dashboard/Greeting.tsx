'use client'

import { useSyncExternalStore } from 'react'
import styles from './dashboard.module.css'

// Time-aware greeting. The salutation depends on the browser clock (user's local
// time), which is external state, so it is read via useSyncExternalStore: the
// server snapshot is the neutral "Hello" (matching the server render, so no
// hydration mismatch), and the client snapshot reflects the local time of day.
function partOfDay(hour: number): string {
  if (hour < 5) return 'Still up'
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  if (hour < 22) return 'Good evening'
  return 'Winding down'
}

// A no-op subscription: the greeting only needs to be correct at mount, not to
// live-update as the clock ticks.
function subscribe(): () => void {
  return () => {}
}

export function Greeting({ name }: { name: string }) {
  const salutation = useSyncExternalStore(
    subscribe,
    () => partOfDay(new Date().getHours()),
    () => 'Hello',
  )
  return (
    <header className={styles.greeting}>
      <p className={styles.kicker}>Your kitchen</p>
      <h1 className={`${styles.greetingTitle} displayType`}>
        {salutation}, {name}
      </h1>
    </header>
  )
}
