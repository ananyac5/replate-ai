'use client'

import { THEMES } from '../../lib/theme/themes.ts'
import { useTheme } from './ThemeProvider.tsx'
import styles from './ThemePicker.module.css'

// Accessible theme picker: a radiogroup of palette swatches. Keyboard operable
// (each option is a real radio input, visually replaced by a swatch), with a
// visible focus ring and the current theme announced as checked.
export function ThemePicker({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = useTheme()
  return (
    <div
      className={`${styles.picker} ${compact ? styles.compact : ''}`}
      role="radiogroup"
      aria-label="Appearance theme"
    >
      {THEMES.map((t) => {
        const selected = t.id === theme
        return (
          <label key={t.id} className={`${styles.option} ${selected ? styles.selected : ''}`}>
            <input
              type="radio"
              name="replate-theme"
              value={t.id}
              checked={selected}
              onChange={() => setTheme(t.id)}
              className={styles.input}
            />
            <span className={styles.swatch} aria-hidden="true" data-theme={t.id}>
              <span className={styles.chipTint} style={{ background: t.seeds.tint }} />
              <span className={styles.chipAccent} style={{ background: t.seeds.accent }} />
              <span className={styles.chipInk} style={{ background: t.seeds.ink }} />
            </span>
            <span className={styles.name}>{t.name}</span>
            {selected ? <span className={styles.check} aria-hidden="true">✓</span> : null}
          </label>
        )
      })}
    </div>
  )
}
