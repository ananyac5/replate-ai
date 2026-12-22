import styles from './Logo.module.css'

export interface LogoProps {
  /** Render on a dark (forest) surface. */
  onDark?: boolean
  showWordmark?: boolean
}

/** RePlate AI brand mark: a leaf resting on a plate, drawn as inline SVG. */
export function Logo({ onDark = false, showWordmark = true }: LogoProps) {
  const leaf = onDark ? '#E9B65C' : '#4E8065'
  const plate = onDark ? '#E4EDE0' : '#173F35'
  return (
    <span className={styles.logo}>
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        {/* plate */}
        <circle cx="16" cy="20" r="10" fill="none" stroke={plate} strokeWidth="2" />
        <circle cx="16" cy="20" r="5.5" fill="none" stroke={plate} strokeWidth="1.3" opacity="0.5" />
        {/* leaf */}
        <path
          d="M16 4c5 2.2 7.5 5.4 7.5 9.2 0 2.6-2.1 4.8-4.9 4.8-3.6 0-6.1-3.4-6.1-8.1 0-2.1.4-4.1 1.5-5.9z"
          fill={leaf}
        />
        <path d="M16 6.5c-.3 3.4-.1 7 .9 10.6" fill="none" stroke={onDark ? '#173F35' : '#F8F7F2'} strokeWidth="1.1" strokeLinecap="round" opacity="0.8" />
      </svg>
      {showWordmark ? (
        <span className={`${styles.wordmark} ${onDark ? styles.onDark : ''}`}>
          RePlate<span className={styles.ai}>AI</span>
        </span>
      ) : null}
    </span>
  )
}
