import type { ReactNode } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Logo } from '../../components/brand/Logo.tsx'
import { LogoutButton } from '../../components/app/LogoutButton.tsx'
import { SideNav, MobileNav } from '../../components/app/AppNav.tsx'
import { ThemeProvider } from '../../components/theme/ThemeProvider.tsx'
import { ThemeMenu } from '../../components/theme/ThemeMenu.tsx'
import { getServerUser } from '../../lib/auth/server.ts'
import { isBackendConfigured } from '../../lib/auth/config.ts'
import styles from './app.module.css'

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Protected-route guard, fail-closed in production (unchanged).
  const configured = isBackendConfigured()
  const isProduction = process.env.NODE_ENV === 'production'
  if (configured || isProduction) {
    const user = await getServerUser()
    if (user === null) redirect('/login')
  }

  return (
    <ThemeProvider>
      <div className={styles.shell}>
        <aside className={styles.sidebar}>
          <Link href="/dashboard" aria-label="RePlate AI" className={styles.sidebarBrand}>
            <Logo />
          </Link>
          <SideNav />
          <div className={styles.sidebarFoot}>
            <ThemeMenu />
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

        <MobileNav />
      </div>
    </ThemeProvider>
  )
}
