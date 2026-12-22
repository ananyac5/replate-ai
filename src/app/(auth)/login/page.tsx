import type { Metadata } from 'next'
import { AuthForm } from '../AuthForm.tsx'
import styles from '../auth.module.css'

export const metadata: Metadata = {
  title: 'Log in · RePlate AI',
}

export default function LoginPage() {
  return (
    <>
      <h1 className={styles.heading}>Welcome back</h1>
      <p className={styles.sub}>Log in to pick up this week&rsquo;s rescue plan.</p>
      <AuthForm mode="login" />
    </>
  )
}
