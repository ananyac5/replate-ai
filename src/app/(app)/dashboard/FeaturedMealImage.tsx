import styles from './dashboard.module.css'

// Reusable featured-meal image region. Final culinary assets are supplied
// separately; until then this always renders an attractive, theme-aware SVG
// fallback (a plate-and-steam line motif) — no external image dependency and no
// unlicensed asset. The `src` prop reserves the API for when real images land
// (a future step will render it); the region keeps a fixed aspect so the layout
// is stable with or without an image.
export function FeaturedMealImage({ title, src }: { title: string | null; src?: string }) {
  const label = title ? `${title} (image coming soon)` : 'Featured meal'
  return (
    <div
      className={styles.featuredFallback}
      role="img"
      aria-label={label}
      data-has-src={src ? 'true' : 'false'}
    >
      <svg viewBox="0 0 120 120" className={styles.fallbackArt} aria-hidden="true" focusable="false">
        <circle cx="60" cy="68" r="34" fill="none" stroke="currentColor" strokeWidth="2.4" opacity="0.65" />
        <circle cx="60" cy="68" r="22" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.4" />
        <path
          d="M48 34c-2-6 1-11 4-14M60 32c-2-6 1-11 4-14M72 34c-2-6 1-11 4-14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          opacity="0.7"
        />
      </svg>
    </div>
  )
}
