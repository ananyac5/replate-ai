'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Icon, type IconName } from '../ui/Icon.tsx'
import styles from './AppNav.module.css'

// Only real, existing routes — no dead links to future features.
const NAV: Array<{ href: string; label: string; icon: IconName }> = [
  { href: '/dashboard', label: 'Home', icon: 'home' },
  { href: '/inventory', label: 'Kitchen', icon: 'kitchen' },
  { href: '/planner', label: 'Planner', icon: 'planner' },
  { href: '/cookbook', label: 'Cookbook', icon: 'cookbook' },
  { href: '/settings', label: 'Settings', icon: 'settings' },
]

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/')
}

// Desktop sidebar nav links.
export function SideNav() {
  const pathname = usePathname() ?? ''
  return (
    <nav className={styles.sideNav} aria-label="Main">
      {NAV.map((item) => {
        const active = isActive(pathname, item.href)
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`${styles.sideLink} ${active ? styles.active : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            <span className={styles.sideIcon}><Icon name={item.icon} /></span>
            <span>{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}

// Floating mobile bottom nav.
export function MobileNav() {
  const pathname = usePathname() ?? ''
  return (
    <nav className={styles.mobileNav} aria-label="Main (mobile)">
      <div className={styles.mobileInner}>
        {NAV.map((item) => {
          const active = isActive(pathname, item.href)
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`${styles.mobileLink} ${active ? styles.mobileActive : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              <Icon name={item.icon} size={22} />
              <span className={styles.mobileLabel}>{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
