'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardHeader } from '../../../components/ui/Card.tsx'
import { Field, Input, Select } from '../../../components/ui/Field.tsx'
import { Button } from '../../../components/ui/Button.tsx'
import { Badge } from '../../../components/ui/Badge.tsx'
import { saveProfileAction } from '../actions.ts'
import styles from './settings.module.css'

// A small, curated set of dietary tags. These match conservatively in the engine
// and are never asserted as allergy-safe.
const DIET_OPTIONS = ['vegetarian', 'vegan', 'pescatarian', 'dairy-free', 'gluten-free', 'nut-free', 'halal', 'kosher']

interface Initial {
  budgetAmount: number | null
  budgetPeriod: 'weekly' | 'monthly'
  householdSize: number
  dietaryConstraints: string[]
}

interface CurrentPeriod {
  period: 'weekly' | 'monthly'
  start: string
  endInclusive: string
  lengthDays: number
  hasProfile: boolean
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  })
}

export function SettingsForm({ initial, currentPeriod }: { initial: Initial; currentPeriod: CurrentPeriod }) {
  const router = useRouter()
  const [budgetAmount, setBudgetAmount] = useState(initial.budgetAmount != null ? String(initial.budgetAmount) : '')
  const [budgetPeriod, setBudgetPeriod] = useState<'weekly' | 'monthly'>(initial.budgetPeriod)
  const [householdSize, setHouseholdSize] = useState(String(initial.householdSize))
  const [diet, setDiet] = useState<string[]>(initial.dietaryConstraints)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [formError, setFormError] = useState<string | null>(null)

  function toggleDiet(tag: string) {
    setDiet((cur) => (cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag]))
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setErrors({})
    setFormError(null)

    // Client-side pre-checks mirror the server validators for fast feedback; the
    // server remains the source of truth and re-validates everything.
    const local: Record<string, string> = {}
    const amount = Number(budgetAmount)
    if (!budgetAmount || !Number.isFinite(amount) || amount < 0) local.budgetAmount = 'Enter a non-negative amount'
    const hh = Number(householdSize)
    if (!Number.isInteger(hh) || hh < 1) local.householdSize = 'Enter a whole number of 1 or more'
    if (Object.keys(local).length > 0) {
      setErrors(local)
      return
    }

    setStatus('saving')
    const res = await saveProfileAction({
      budgetAmount: amount,
      budgetPeriod,
      householdSize: hh,
      dietaryConstraints: diet,
    })
    if (res.ok) {
      setStatus('saved')
      router.refresh()
      setTimeout(() => setStatus('idle'), 2500)
    } else {
      setStatus('error')
      if (res.error?.fields) setErrors(res.error.fields)
      setFormError(res.error?.message ?? 'Could not save your preferences.')
    }
  }

  const periodLabel = currentPeriod.period === 'weekly' ? 'Weekly (7 days)' : 'Monthly (28-day period)'

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
      <Card>
        <CardHeader title="Grocery budget" subtitle="Used as the cap for budget-aware planning" />
        <div className={styles.row}>
          <Field label="Budget amount (USD)" error={errors.budgetAmount} hint="Your spending cap for one budget period.">
            {({ id, describedBy, invalid }) => (
              <Input
                id={id} aria-describedby={describedBy} invalid={invalid}
                inputMode="decimal" type="number" min="0" step="0.01"
                value={budgetAmount} onChange={(e) => setBudgetAmount(e.target.value)}
                placeholder="50.00"
              />
            )}
          </Field>
          <Field label="Budget period" error={errors.budgetPeriod}>
            {({ id, describedBy, invalid }) => (
              <Select id={id} aria-describedby={describedBy} invalid={invalid}
                value={budgetPeriod} onChange={(e) => setBudgetPeriod(e.target.value as 'weekly' | 'monthly')}>
                <option value="weekly">Weekly (7 days)</option>
                <option value="monthly">Monthly (28-day period)</option>
              </Select>
            )}
          </Field>
        </div>

        <div className={styles.periodNote} role="note">
          <span className={styles.periodNoteLabel}>Current {currentPeriod.period} period</span>
          {currentPeriod.hasProfile ? (
            <span className={styles.periodNoteValue}>
              {formatDate(currentPeriod.start)} – {formatDate(currentPeriod.endInclusive)}
              <span className={styles.periodNoteSub}> · {periodLabel}, fixed boundaries</span>
            </span>
          ) : (
            <span className={styles.periodNoteSub}>Save your budget to set the period boundaries.</span>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Household" subtitle="Scales serving quantities" />
        <Field label="Household size" error={errors.householdSize} hint="Number of people the plan should serve.">
          {({ id, describedBy, invalid }) => (
            <Input
              id={id} aria-describedby={describedBy} invalid={invalid}
              type="number" min="1" step="1" inputMode="numeric"
              value={householdSize} onChange={(e) => setHouseholdSize(e.target.value)}
              className={styles.narrow}
            />
          )}
        </Field>
      </Card>

      <Card>
        <CardHeader
          title="Dietary preferences"
          subtitle="Matched conservatively — not an allergy-safety guarantee"
        />
        <fieldset className={styles.diet}>
          <legend className="srOnly">Dietary preferences</legend>
          {DIET_OPTIONS.map((tag) => {
            const on = diet.includes(tag)
            return (
              <label key={tag} className={`${styles.chip} ${on ? styles.chipOn : ''}`}>
                <input
                  type="checkbox" className="srOnly" checked={on}
                  onChange={() => toggleDiet(tag)}
                />
                {tag}
              </label>
            )
          })}
        </fieldset>
      </Card>

      <div className={styles.actions}>
        <Button type="submit" disabled={status === 'saving'}>
          {status === 'saving' ? 'Saving…' : 'Save preferences'}
        </Button>
        {status === 'saved' ? <Badge tone="sage" dot>Saved</Badge> : null}
        {formError ? <p className={styles.formError} role="alert">{formError}</p> : null}
      </div>
    </form>
  )
}
