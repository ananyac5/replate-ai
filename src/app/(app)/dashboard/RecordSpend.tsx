'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '../../../components/ui/Button.tsx'
import { Field, Input } from '../../../components/ui/Field.tsx'
import { recordSpendAction } from '../actions.ts'
import styles from './dashboard.module.css'

// Records measured grocery spending for the current fixed budget period. The
// period anchor is derived server-side; the client only sends an amount.
export function RecordSpend() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null); setFieldError(null)
    const n = Number(amount)
    if (amount === '' || !Number.isFinite(n) || n < 0) { setFieldError('Enter a non-negative amount'); return }
    setBusy(true)
    const res = await recordSpendAction({ amount: n, note: note.trim() || null })
    setBusy(false)
    if (res.ok) {
      setAmount(''); setNote(''); setOpen(false)
      router.refresh()
      return
    }
    setError(res.error?.message ?? 'Could not record spending.')
  }

  if (!open) {
    return (
      <div className={styles.recordFoot}>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Record spending</Button>
      </div>
    )
  }

  return (
    <form className={styles.recordForm} onSubmit={submit} noValidate>
      <Field label="Amount spent (USD)" error={fieldError ?? undefined}>
        {({ id, describedBy, invalid }) => (
          <Input id={id} aria-describedby={describedBy} invalid={invalid} type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoFocus />
        )}
      </Field>
      <Field label="Note" hint="Optional">
        {({ id }) => <Input id={id} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. weekly shop" />}
      </Field>
      {error ? <p className={styles.recordError} role="alert">{error}</p> : null}
      <div className={styles.recordActions}>
        <Button variant="ghost" size="sm" type="button" onClick={() => { setOpen(false); setError(null); setFieldError(null) }}>Cancel</Button>
        <Button size="sm" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add'}</Button>
      </div>
    </form>
  )
}
