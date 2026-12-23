'use client'

import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { DEFAULT_THEME, THEME_STORAGE_KEY, isThemeId, type ThemeId } from '../../lib/theme/themes.ts'

interface ThemeContextValue {
  theme: ThemeId
  setTheme: (id: ThemeId) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

// The applied theme lives on <html data-theme> (set before paint by ThemeScript).
// We read it with useSyncExternalStore so React stays in sync with that external
// DOM state WITHOUT a setState-in-effect: the server snapshot is the default
// (matching the server-rendered attribute, so no hydration mismatch), and the
// client snapshot reads the real attribute the pre-paint script applied.

function getClientSnapshot(): ThemeId {
  const applied = document.documentElement.getAttribute('data-theme')
  return isThemeId(applied) ? applied : DEFAULT_THEME
}

function getServerSnapshot(): ThemeId {
  return DEFAULT_THEME
}

function subscribe(onChange: () => void): () => void {
  // Re-read when another tab changes the stored theme, or when setTheme below
  // dispatches our custom event after mutating the attribute.
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY) onChange()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener('replate-theme-change', onChange)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('replate-theme-change', onChange)
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot)

  const setTheme = useCallback((id: ThemeId) => {
    document.documentElement.setAttribute('data-theme', id) // instant, no reload
    try {
      localStorage.setItem(THEME_STORAGE_KEY, id)
    } catch {
      /* storage unavailable (private mode) — theme still applies for the session */
    }
    // Notify this tab's subscribers (storage event only fires in OTHER tabs).
    window.dispatchEvent(new Event('replate-theme-change'))
  }, [])

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within a ThemeProvider')
  return ctx
}
