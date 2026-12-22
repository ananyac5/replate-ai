'use client'

import { useState } from 'react'
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Modal,
  ProgressBar,
  Select,
  Skeleton,
  Tabs,
  ToastProvider,
  useToast,
} from '../../components/ui/index.ts'
import styles from './showcase.module.css'

const SWATCHES: Array<{ name: string; token: string; hex: string; onDark?: boolean }> = [
  { name: 'Forest', token: '--color-forest', hex: '#173F35', onDark: true },
  { name: 'Sage', token: '--color-sage', hex: '#4E8065', onDark: true },
  { name: 'Mint', token: '--color-mint', hex: '#E4EDE0' },
  { name: 'Cream', token: '--color-cream', hex: '#F8F7F2' },
  { name: 'Amber', token: '--color-amber', hex: '#E9B65C' },
]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  )
}

function ToastButtons() {
  const toast = useToast()
  return (
    <div className={styles.row}>
      <Button variant="secondary" onClick={() => toast.show('Inventory saved.', 'success')}>
        Success toast
      </Button>
      <Button variant="secondary" onClick={() => toast.show('Plan recalculated.', 'info')}>
        Info toast
      </Button>
      <Button variant="secondary" onClick={() => toast.show('Could not reach the server.', 'danger')}>
        Danger toast
      </Button>
    </div>
  )
}

export function Showcase() {
  const [modalOpen, setModalOpen] = useState(false)

  return (
    <ToastProvider>
      <main className={styles.page}>
        <header className={styles.hero}>
          <Badge tone="amber" dot>
            Design preview · temporary until Phase 4.7
          </Badge>
          <h1 className={styles.heroTitle}>RePlate AI component library</h1>
          <p className={styles.heroLead}>
            A temporary design preview to verify tokens, typography, and primitives. This page will be
            replaced by the real interactive guest demo in Phase 4.7. Presentation only — no data, no authentication.
          </p>
        </header>

        <Section title="Palette">
          <div className={styles.swatches}>
            {SWATCHES.map((s) => (
              <div key={s.token} className={styles.swatch}>
                <div
                  className={styles.swatchChip}
                  style={{ background: `var(${s.token})`, color: s.onDark ? '#fff' : 'var(--color-forest)' }}
                >
                  {s.hex}
                </div>
                <div className={styles.swatchMeta}>
                  <strong>{s.name}</strong>
                  <code>{s.token}</code>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Typography">
          <div className={styles.type}>
            <h1>Display heading — eat well, waste less</h1>
            <h2>Section heading — this week&rsquo;s rescue plan</h2>
            <h3>Card heading — spinach expires in 2 days</h3>
            <p>
              Body copy sets the calm, confident tone of a sustainability product. Generous line height and a
              restrained palette keep dense meal-planning data readable.
            </p>
            <p className={styles.muted}>Muted secondary text for hints and captions.</p>
          </div>
        </Section>

        <Section title="Buttons">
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
        </Section>

        <Section title="Badges">
          <div className={styles.row}>
            <Badge tone="neutral">Neutral</Badge>
            <Badge tone="sage" dot>Fresh</Badge>
            <Badge tone="amber" dot>Use soon</Badge>
            <Badge tone="danger" dot>Expires today</Badge>
            <Badge tone="forest">Vegetarian</Badge>
          </div>
        </Section>

        <Section title="Cards">
          <div className={styles.cardGrid}>
            <Card>
              <CardHeader title="Inventory" subtitle="6 items on hand" action={<Badge tone="amber">2 expiring</Badge>} />
              <p className={styles.muted}>A surface card for primary content blocks.</p>
            </Card>
            <Card tone="mint">
              <CardHeader title="Budget" subtitle="This week" />
              <ProgressBar value={0.62} tone="sage" valueText="$28 of $45 remaining" />
            </Card>
            <Card tone="forest">
              <CardHeader title="Rescued this month" />
              <p className={styles.bigStat}>14 items</p>
              <p className={styles.statNote}>projected estimate</p>
            </Card>
          </div>
        </Section>

        <Section title="Progress">
          <div className={styles.stackCol}>
            <ProgressBar label="Budget remaining" value={0.62} tone="sage" valueText="62% remaining" />
            <ProgressBar label="Spent toward weekly cap" value={0.82} tone="amber" valueText="82% spent" />
            <ProgressBar label="Over budget" value={1} tone="danger" valueText="100% used" />
          </div>
        </Section>

        <Section title="Form controls">
          <div className={styles.formGrid}>
            <Field label="Ingredient name" hint="As it appears on your receipt">
              {({ id, describedBy, invalid }) => (
                <Input id={id} aria-describedby={describedBy} invalid={invalid} placeholder="e.g. spinach" />
              )}
            </Field>
            <Field label="Unit">
              {({ id }) => (
                <Select id={id} defaultValue="g">
                  <option value="g">grams (g)</option>
                  <option value="kg">kilograms (kg)</option>
                  <option value="piece">pieces</option>
                </Select>
              )}
            </Field>
            <Field label="Budget amount" error="Enter an amount of at least $0.">
              {({ id, describedBy, invalid }) => (
                <Input id={id} aria-describedby={describedBy} invalid={invalid} defaultValue="-5" inputMode="decimal" />
              )}
            </Field>
          </div>
        </Section>

        <Section title="Tabs">
          <Tabs
            label="Example sections"
            items={[
              { id: 'plan', label: 'This week', content: <p className={styles.muted}>Seven dinners planned around what expires first.</p> },
              { id: 'insights', label: 'Insights', content: <p className={styles.muted}>Measured outcomes and projected estimates, kept separate.</p> },
              { id: 'history', label: 'History', content: <p className={styles.muted}>Past plans and recorded consumption.</p> },
            ]}
          />
        </Section>

        <Section title="Overlays and feedback">
          <div className={styles.row}>
            <Button onClick={() => setModalOpen(true)}>Open modal</Button>
          </div>
          <ToastButtons />
          <Modal
            open={modalOpen}
            onClose={() => setModalOpen(false)}
            title="Confirm this week's plan"
            footer={
              <>
                <Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
                <Button onClick={() => setModalOpen(false)}>Confirm plan</Button>
              </>
            }
          >
            <p>
              This plan uses ingredients already in your kitchen first and estimates a small grocery top-up.
              Savings shown are projected estimates, not measured outcomes.
            </p>
          </Modal>
        </Section>

        <Section title="Empty & loading states">
          <div className={styles.cardGrid}>
            <EmptyState
              icon="🥬"
              title="No ingredients yet"
              description="Add what's in your fridge and pantry to start rescuing food before it expires."
              action={<Button>Add an ingredient</Button>}
            />
            <Card>
              <CardHeader title="Loading plan" />
              <div className={styles.stackCol}>
                <Skeleton height="20px" width="60%" />
                <Skeleton lines={3} />
                <Skeleton height="40px" radius="var(--radius-md)" />
              </div>
            </Card>
          </div>
        </Section>
      </main>
    </ToastProvider>
  )
}
