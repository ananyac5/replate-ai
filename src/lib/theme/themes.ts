// Shared theme constants (no SDK, no server-only). Used by the client theme
// provider, the pre-paint script, and the preview. The ids match the
// [data-theme="..."] blocks in src/app/themes.css.

export const THEME_IDS = ['matcha', 'blueberry', 'peach', 'lavender', 'sunday', 'midnight'] as const
export type ThemeId = (typeof THEME_IDS)[number]

export const DEFAULT_THEME: ThemeId = 'matcha'
export const THEME_STORAGE_KEY = 'replate-theme'

export interface ThemeMeta {
  id: ThemeId
  name: string
  // The three palette seeds, for swatches in the picker. Presentation only.
  seeds: { tint: string; ink: string; accent: string }
  dark: boolean
}

export const THEMES: ThemeMeta[] = [
  { id: 'matcha', name: 'Matcha Kitchen', seeds: { tint: '#E7ECDF', ink: '#35472D', accent: '#738B59' }, dark: false },
  { id: 'blueberry', name: 'Blueberry Jam', seeds: { tint: '#DEE8F0', ink: '#30465D', accent: '#6D87A5' }, dark: false },
  { id: 'peach', name: 'Peach Cobbler', seeds: { tint: '#F5E3D8', ink: '#714A3D', accent: '#B97760' }, dark: false },
  { id: 'lavender', name: 'Lavender Tea', seeds: { tint: '#EDE4F3', ink: '#584369', accent: '#9479AB' }, dark: false },
  { id: 'sunday', name: 'Sunday Morning', seeds: { tint: '#F5ECDD', ink: '#59432C', accent: '#A17D46' }, dark: false },
  { id: 'midnight', name: 'Midnight Kitchen', seeds: { tint: '#191E1B', ink: '#F0EBDD', accent: '#91AA79' }, dark: true },
]

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value)
}
