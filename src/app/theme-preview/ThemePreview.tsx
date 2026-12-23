'use client'

import { useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { Card, CardHeader } from '../../components/ui/Card.tsx'
import { Badge } from '../../components/ui/Badge.tsx'
import { Field, Input, Select } from '../../components/ui/Field.tsx'
import { ProgressBar } from '../../components/ui/ProgressBar.tsx'
import { ThemePicker } from '../../components/theme/ThemePicker.tsx'
import { useTheme } from '../../components/theme/ThemeProvider.tsx'
import { THEMES } from '../../lib/theme/themes.ts'
import styles from './theme-preview.module.css'

export function ThemePreview() {
  const { theme } = useTheme()
  const current = THEMES.find((t) => t.id === theme)
  const [text, setText] = useState('')

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <p className={styles.kicker}>Theme foundation · development preview</p>
        <h1 className={`${styles.display} displayType`}>A premium digital cookbook, your caring kitchen companion</h1>
        <p className={styles.lede}>
          Switch themes below — the change is instant and remembered on this device. Everything on
          this page re-skins live from the semantic tokens. {current ? `Current theme: ${current.name}.` : ''}
        </p>
      </header>

      <section className={styles.section} aria-labelledby="themes-h">
        <h2 id="themes-h" className={styles.sectionTitle}>Themes</h2>
        <ThemePicker />
      </section>

      <section className={styles.section} aria-labelledby="type-h">
        <h2 id="type-h" className={styles.sectionTitle}>Typography</h2>
        <Card>
          <p className={styles.swatchLabel}>Editorial display (Fraunces)</p>
          <p className={`${styles.display} displayType`}>Tonight: rescue the spinach</p>
          <p className={`${styles.displayItalic} displayType`}>Soft, warm, unhurried.</p>
          <hr className={styles.rule} />
          <p className={styles.swatchLabel}>Body (Geist)</p>
          <p className={styles.body}>
            We’ll build a budget-aware plan around what you already have — no judgement, no waste.
            Readable body text at a comfortable measure, paired with the expressive display face above.
          </p>
          <p className={styles.caption}>A quieter caption, for secondary detail.</p>
        </Card>
      </section>

      <section className={styles.section} aria-labelledby="buttons-h">
        <h2 id="buttons-h" className={styles.sectionTitle}>Buttons &amp; interaction states</h2>
        <Card>
          <div className={styles.row}>
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button disabled>Disabled</Button>
          </div>
          <div className={styles.row}>
            <Button size="sm">Small</Button>
            <Button size="md">Medium</Button>
            <Button size="lg">Large</Button>
          </div>
          <p className={styles.caption}>Tab to a control to see the focus ring; hover and press for state changes.</p>
        </Card>
      </section>

      <section className={styles.section} aria-labelledby="forms-h">
        <h2 id="forms-h" className={styles.sectionTitle}>Form controls</h2>
        <Card>
          <div className={styles.formGrid}>
            <Field label="Ingredient" hint="Smart defaults; minimal typing.">
              {({ id, describedBy }) => (
                <Input id={id} aria-describedby={describedBy} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. spinach" />
              )}
            </Field>
            <Field label="Storage">
              {({ id }) => (
                <Select id={id} defaultValue="refrigerator">
                  <option value="pantry">Pantry</option>
                  <option value="refrigerator">Refrigerator</option>
                  <option value="freezer">Freezer</option>
                </Select>
              )}
            </Field>
            <Field label="Budget" error="Enter a non-negative amount">
              {({ id, describedBy, invalid }) => (
                <Input id={id} aria-describedby={describedBy} invalid={invalid} defaultValue="-5" />
              )}
            </Field>
          </div>
        </Card>
      </section>

      <section className={styles.section} aria-labelledby="cards-h">
        <h2 id="cards-h" className={styles.sectionTitle}>Cards &amp; badges</h2>
        <div className={styles.cardGrid}>
          <Card>
            <CardHeader title="This week's plan" subtitle="Rescue-first, budget-aware" action={<Badge tone="forest">Active</Badge>} />
            <p className={styles.body}>Four meals planned around what expires first.</p>
            <ProgressBar value={0.45} label="Grocery budget used" valueText="45% of budget used" />
          </Card>
          <Card tone="mint">
            <CardHeader title="Use soon" subtitle="An estimate, not a food-safety guarantee" />
            <ul className={styles.list}>
              <li className={styles.listItem}><span>Spinach</span><span className={styles.urgencyHigh}>1 day left</span></li>
              <li className={styles.listItem}><span>Milk</span><span className={styles.urgencyMed}>2 days left</span></li>
              <li className={styles.listItem}><span>Rice</span><span className={styles.urgencyLow}>plenty of time</span></li>
            </ul>
          </Card>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="status-h">
        <h2 id="status-h" className={styles.sectionTitle}>Status colours (constant across themes)</h2>
        <Card>
          <div className={styles.row}>
            <Badge tone="sage" dot>Measured</Badge>
            <Badge tone="amber">Projected / estimate</Badge>
            <Badge tone="danger">Over budget</Badge>
            <Badge tone="neutral">Neutral</Badge>
            <Badge tone="forest">Active</Badge>
          </div>
          <div className={styles.statusRow}>
            <span className={styles.statusChip} data-kind="low">Low urgency</span>
            <span className={styles.statusChip} data-kind="med">Warning</span>
            <span className={styles.statusChip} data-kind="high">Error / urgent</span>
          </div>
          <p className={styles.caption}>Urgency, warning, and error keep meaningful, distinct hues in every theme — they are not recoloured to the palette.</p>
        </Card>
      </section>

      <section className={styles.section} aria-labelledby="nav-h">
        <h2 id="nav-h" className={styles.sectionTitle}>Navigation concept</h2>
        <Card padded={false}>
          <nav className={styles.navConcept} aria-label="Preview navigation (non-functional)">
            {['Home', 'Kitchen', 'Planner', 'Cookbook', 'Settings'].map((label, i) => (
              <span key={label} className={`${styles.navItem} ${i === 0 ? styles.navActive : ''}`}>{label}</span>
            ))}
          </nav>
        </Card>
      </section>

      <footer className={styles.footer}>
        <p className={styles.caption}>Development-only preview · not shipped to production · no real data.</p>
      </footer>
    </div>
  )
}
