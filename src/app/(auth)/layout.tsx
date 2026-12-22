import type { ReactNode } from 'react'
import Link from 'next/link'
import { Logo } from '../../components/brand/Logo.tsx'
import styles from './auth.module.css'

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.shell}>
      <aside className={styles.brandPanel}>
        <Link href="/" aria-label="RePlate AI home">
          <Logo onDark />
        </Link>
        <div className={styles.brandCopy}>
          <h2 className={styles.brandTitle}>Eat well. Spend less. Waste nothing.</h2>
          <p className={styles.brandLead}>
            Plan a week of meals around the food you already have, before it spoils.
          </p>
        </div>
        <p className={styles.brandFoot}>Built on AWS Amplify for the Amplify Your Ideas Hackathon.</p>
      </aside>
      <main className={styles.formPanel}>
        <div className={styles.formInner}>{children}</div>
      </main>
    </div>
  )
}
