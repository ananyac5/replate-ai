import { DEFAULT_THEME, THEME_IDS, THEME_STORAGE_KEY } from '../../lib/theme/themes.ts'

// Inline, render-blocking script injected into <head>. It runs BEFORE first
// paint and before React hydration, reads the saved theme from localStorage,
// validates it against the allowed ids, and writes data-theme on <html>. Because
// it runs before paint there is no theme flash, and because it only mutates an
// attribute the server already rendered (matcha), it causes no hydration
// mismatch (the <html> carries suppressHydrationWarning for this attribute).
//
// The script is a static string built from shared constants, so it cannot drift
// from the real theme ids. No user input is interpolated.
export function ThemeScript() {
  const ids = JSON.stringify(THEME_IDS)
  const js = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var d=${JSON.stringify(DEFAULT_THEME)};var allow=${ids};var t=localStorage.getItem(k);var chosen=(t&&allow.indexOf(t)>-1)?t:d;document.documentElement.setAttribute('data-theme',chosen);}catch(e){}})();`
  return <script dangerouslySetInnerHTML={{ __html: js }} />
}
