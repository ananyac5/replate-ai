import type { ReactNode } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Logo } from '../../components/brand/Logo.tsx'
import { LogoutButton } from '../../components/app/LogoutButton.tsx'
import { getServerUser } from '../../lib/auth/server.ts'
import { isBackendConfigured } from '../../lib/auth/config.ts'
import styles from './app.module.css'

const NAV = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/inventory', label: 'Inventory' },
  { href: '/planner', label: 'Planner' },
  { href: '/settings', label: 'Settings' },
]

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Protected-route guard, fail-closed in production.
  //
  // - Production runtime: ALWAYS require a valid server-side session. If the
  //   backend is unconfigured in production, there is no way to establish a
  //   session, so access is denied (redirect to /login). Preview mode can never
  //   bypass authentication in a deployed production build.
  // - Development/preview without a configured backend: render the shell so the
  //   interface is reviewable locally, with a clear preview banner.
  const configured = isBackendConfigured()
  const isProduction = process.env.NODE_ENV === 'production'
  if (configured || isProduction) {
    const user = await getServerUser()
    if (user === null) redirect('/login')
  }

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <Link href="/dashboard" aria-label="RePlate AI" className={styles.sidebarBrand}>
          <Logo />
        </Link>
        <nav className={styles.nav} aria-label="Application">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href} className={styles.navLink}>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className={styles.sidebarFoot}>
          <LogoutButton />
        </div>
      </aside>

      <div className={styles.content}>
        {!configured ? (
          <div className={styles.previewBanner} role="status">
            Preview mode — backend not connected. Screens render without real data until the backend is deployed.
          </div>
        ) : null}
        <main className={styles.main}>{children}</main>
      </div>

      <nav className={styles.tabbar} aria-label="Application (mobile)">
        {NAV.map((item) => (
          <Link key={item.href} href={item.href} className={styles.tab}>
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  )
}
