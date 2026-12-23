'use client'

import { useEffect, useRef, useState } from 'react'
import { ThemePicker } from './ThemePicker.tsx'
import { useTheme } from './ThemeProvider.tsx'
import { THEMES } from '../../lib/theme/themes.ts'
import styles from './ThemeMenu.module.css'

// Compact theme control for the app shell: a button showing the current theme's
// swatch that toggles an accessible panel of the full picker. Closes on Escape
// and on outside click.
export function ThemeMenu() {
  const { theme } = useTheme()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const current = THEMES.find((t) => t.id === theme)

  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className={styles.wrap} ref={ref}>
      <button
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={styles.swatch} aria-hidden="true">
          <span style={{ background: current?.seeds.tint }} />
          <span style={{ background: current?.seeds.accent }} />
          <span style={{ background: current?.seeds.ink }} />
        </span>
        <span className={styles.label}>{current?.name ?? 'Theme'}</span>
      </button>
      {open ? (
        <div className={styles.panel} role="dialog" aria-label="Choose a theme">
          <p className={styles.panelTitle}>Appearance</p>
          <ThemePicker compact />
        </div>
      ) : null}
    </div>
  )
}
