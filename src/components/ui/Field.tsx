import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react'
import { useId } from 'react'
import styles from './Field.module.css'

export interface FieldProps {
  label: string
  hint?: ReactNode
  error?: string
  children: (props: { id: string; describedBy?: string; invalid: boolean }) => ReactNode
}

/** Accessible label + hint + error wrapper. Wires id/aria automatically. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errId = error ? `${id}-err` : undefined
  const describedBy = [hintId, errId].filter(Boolean).join(' ') || undefined
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      {hint ? (
        <p className={styles.hint} id={hintId}>
          {hint}
        </p>
      ) : null}
      {children({ id, describedBy, invalid: Boolean(error) })}
      {error ? (
        <p className={styles.error} id={errId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
}

export function Input({ invalid = false, className, ...rest }: InputProps) {
  return <input className={`${styles.control} ${invalid ? styles.invalid : ''} ${className ?? ''}`} aria-invalid={invalid || undefined} {...rest} />
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean
}

export function Select({ invalid = false, className, children, ...rest }: SelectProps) {
  return (
    <div className={styles.selectWrap}>
      <select className={`${styles.control} ${styles.select} ${invalid ? styles.invalid : ''} ${className ?? ''}`} aria-invalid={invalid || undefined} {...rest}>
        {children}
      </select>
      <span className={styles.caret} aria-hidden="true">▾</span>
    </div>
  )
}
