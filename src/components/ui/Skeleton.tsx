import styles from './Skeleton.module.css'

export interface SkeletonProps {
  width?: string
  height?: string
  radius?: string
  /** Render multiple stacked lines. */
  lines?: number
}

export function Skeleton({ width = '100%', height = '16px', radius = 'var(--radius-sm)', lines = 1 }: SkeletonProps) {
  if (lines > 1) {
    return (
      <div className={styles.stack} aria-hidden="true">
        {Array.from({ length: lines }).map((_, i) => (
          <span
            key={i}
            className={styles.skeleton}
            style={{ width: i === lines - 1 ? '70%' : width, height, borderRadius: radius }}
          />
        ))}
      </div>
    )
  }
  return <span className={styles.skeleton} style={{ width, height, borderRadius: radius }} aria-hidden="true" />
}
