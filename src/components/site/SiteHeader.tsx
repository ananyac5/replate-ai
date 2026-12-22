import Link from 'next/link'
import { Logo } from '../brand/Logo.tsx'
import { Button } from '../ui/Button.tsx'
import styles from './SiteHeader.module.css'

/** Public marketing header. Static, no auth state. */
export function SiteHeader() {
  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand} aria-label="RePlate AI home">
          <Logo />
        </Link>
        <nav className={styles.nav} aria-label="Primary">
          <a href="#problem" className={styles.link}>The problem</a>
          <a href="#features" className={styles.link}>How it helps</a>
          <a href="#how" className={styles.link}>How it works</a>
        </nav>
        <div className={styles.actions}>
          <Link href="/login">
            <Button variant="ghost" size="sm">Log in</Button>
          </Link>
          <Link href="/signup">
            <Button size="sm">Get started</Button>
          </Link>
        </div>
      </div>
    </header>
  )
}
