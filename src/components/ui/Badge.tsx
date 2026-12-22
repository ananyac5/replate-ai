import type { ReactNode } from 'react'
import styles from './Badge.module.css'

type Tone = 'neutral' | 'sage' | 'amber' | 'danger' | 'forest'

export interface BadgeProps {
  tone?: Tone
  children: ReactNode
  /** Optional leading dot for status badges. */
  dot?: boolean
}

export function Badge({ tone = 'neutral', dot = false, children }: BadgeProps) {
  return (
    <span className={`${styles.badge} ${styles[tone]}`}>
      {dot ? <span className={styles.dot} aria-hidden="true" /> : null}
      {children}
    </span>
  )
}
