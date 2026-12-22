import Link from 'next/link'
import { Logo } from '../brand/Logo.tsx'
import styles from './SiteFooter.module.css'

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.brandCol}>
          <Logo onDark />
          <p className={styles.tagline}>Eat well. Spend less. Waste nothing.</p>
        </div>
        <nav className={styles.cols} aria-label="Footer">
          <div className={styles.col}>
            <h4 className={styles.colTitle}>Product</h4>
            <a href="#features" className={styles.link}>How it helps</a>
            <a href="#how" className={styles.link}>How it works</a>
            <Link href="/demo" className={styles.link}>Design preview</Link>
          </div>
          <div className={styles.col}>
            <h4 className={styles.colTitle}>Get started</h4>
            <Link href="/signup" className={styles.link}>Create an account</Link>
            <Link href="/login" className={styles.link}>Log in</Link>
          </div>
        </nav>
      </div>
      <div className={styles.base}>
        <span>Built for the AWS Amplify Your Ideas Hackathon · Social Good.</span>
        <span>© {new Date().getFullYear()} RePlate AI</span>
      </div>
    </footer>
  )
}
