'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { getBackend } from '../../lib/auth/client.ts'
import { isBackendConfigured } from '../../lib/auth/config.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Field, Input } from '../../components/ui/Field.tsx'
import styles from './auth.module.css'

type Mode = 'login' | 'signup'

const MIN_PASSWORD = 8

function messageForCode(code: string | undefined, fallback: string): string {
  switch (code) {
    case 'INVALID_EMAIL_OR_PASSWORD':
      return 'That email or password is incorrect.'
    case 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL':
      return 'An account with that email already exists. Try logging in.'
    case 'PASSWORD_TOO_SHORT':
      return `Your password must be at least ${MIN_PASSWORD} characters.`
    default:
      return fallback
  }
}

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter()
  const configured = isBackendConfigured()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; email?: string; password?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function validate(): boolean {
    const errs: typeof fieldErrors = {}
    if (mode === 'signup' && name.trim().length === 0) errs.name = 'Enter your name.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Enter a valid email address.'
    if (password.length < MIN_PASSWORD) errs.password = `Use at least ${MIN_PASSWORD} characters.`
    setFieldErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setFormError(null)
    setInfo(null)
    if (!validate()) return
    const backend = getBackend()
    if (backend === null) {
      setFormError('The backend is not available yet. Sign-in will work once the backend is deployed.')
      return
    }
    setLoading(true)
    try {
      if (mode === 'signup') {
        const { data, error } = await backend.auth.signUp.email({
          email: email.trim(),
          password,
          name: name.trim(),
        })
        if (error) {
          setFormError(messageForCode(error.code, 'Could not create your account. Please try again.'))
          return
        }
        // When email verification is required, data.session is null.
        if (data?.session) {
          router.push('/dashboard')
        } else {
          setInfo('Check your email to verify your account, then log in.')
        }
      } else {
        const { error } = await backend.auth.signIn.email({ email: email.trim(), password })
        if (error) {
          if (error.status === 0) {
            setFormError('Could not reach the server. Check your connection and try again.')
          } else {
            setFormError(messageForCode(error.code, 'Could not log you in. Please try again.'))
          }
          return
        }
        router.push('/dashboard')
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
      {!configured ? (
        <p className={styles.notice} role="status">
          Preview mode: the backend is not connected yet, so sign-in is disabled. The interface below is fully interactive.
        </p>
      ) : null}

      {mode === 'signup' ? (
        <Field label="Name" error={fieldErrors.name}>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              name="name"
              autoComplete="name"
              value={name}
              invalid={invalid}
              aria-describedby={describedBy}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alex Rivera"
            />
          )}
        </Field>
      ) : null}

      <Field label="Email" error={fieldErrors.email}>
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            invalid={invalid}
            aria-describedby={describedBy}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@university.edu"
          />
        )}
      </Field>

      <Field
        label="Password"
        hint={mode === 'signup' ? `At least ${MIN_PASSWORD} characters.` : undefined}
        error={fieldErrors.password}
      >
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            name="password"
            type="password"
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            value={password}
            invalid={invalid}
            aria-describedby={describedBy}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        )}
      </Field>

      {formError ? (
        <p className={styles.formError} role="alert">
          {formError}
        </p>
      ) : null}
      {info ? (
        <p className={styles.info} role="status">
          {info}
        </p>
      ) : null}

      <Button type="submit" size="lg" fullWidth disabled={loading}>
        {loading ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Log in'}
      </Button>

      <p className={styles.alt}>
        {mode === 'signup' ? (
          <>Already have an account? <Link href="/login" className={styles.altLink}>Log in</Link></>
        ) : (
          <>New to RePlate AI? <Link href="/signup" className={styles.altLink}>Create an account</Link></>
        )}
      </p>
    </form>
  )
}
