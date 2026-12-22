import styles from './ProgressBar.module.css'

export interface ProgressBarProps {
  /** 0..1 fraction filled. */
  value: number
  tone?: 'sage' | 'amber' | 'danger' | 'forest'
  label?: string
  /** Shown to assistive tech; defaults to a percentage. */
  valueText?: string
}

export function ProgressBar({ value, tone = 'sage', label, valueText }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
  const pct = Math.round(clamped * 100)
  return (
    <div className={styles.wrap}>
      {label ? <div className={styles.label}>{label}</div> : null}
      <div
        className={styles.track}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={valueText ?? `${pct}%`}
        aria-label={label}
      >
        <div className={`${styles.fill} ${styles[tone]}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
