import type { Metadata } from 'next'
import { AuthForm } from '../AuthForm.tsx'
import styles from '../auth.module.css'

export const metadata: Metadata = {
  title: 'Create your account · RePlate AI',
}

export default function SignupPage() {
  return (
    <>
      <h1 className={styles.heading}>Create your account</h1>
      <p className={styles.sub}>Start rescuing food and planning around your budget.</p>
      <AuthForm mode="signup" />
    </>
  )
}
