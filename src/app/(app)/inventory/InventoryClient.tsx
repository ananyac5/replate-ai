'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '../../../components/ui/Button.tsx'
import { Badge } from '../../../components/ui/Badge.tsx'
import { Modal } from '../../../components/ui/Modal.tsx'
import { Field, Input, Select } from '../../../components/ui/Field.tsx'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import {
  createInventoryAction,
  updateInventoryAction,
  removeInventoryAction,
  recordConsumptionAction,
} from '../actions.ts'
import styles from './inventory.module.css'

export interface InventoryView {
  id: number
  name: string
  quantity: number
  unit: string
  cost: number
  purchasedAt: string | null
  expiresOn: string | null
  storage: 'pantry' | 'refrigerator' | 'freezer'
  perishabilityHint: 0 | 1 | 2 | 3
  urgencyScore: number
  status: 'eligible' | 'confirm' | 'expired' | 'excluded'
  daysLeft: number | null
}

const UNITS = ['g', 'kg', 'ml', 'l', 'tsp', 'tbsp', 'cup', 'piece', 'slice', 'can', 'bunch', 'oz', 'lb']
const STORAGES = ['pantry', 'refrigerator', 'freezer'] as const
type SortKey = 'urgency' | 'expiry' | 'name'

function urgencyTone(score: number): 'sage' | 'amber' | 'danger' {
  if (score >= 66) return 'danger'
  if (score >= 33) return 'amber'
  return 'sage'
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function daysLeftLabel(item: InventoryView): string {
  if (item.status === 'expired') return 'Past date'
  if (item.expiresOn === null) return 'No date'
  if (item.daysLeft === null) return formatDate(item.expiresOn)
  if (item.daysLeft <= 0) return 'Due today'
  if (item.daysLeft === 1) return '1 day left'
  return `${item.daysLeft} days left`
}

interface FormState {
  name: string
  quantity: string
  unit: string
  cost: string
  purchasedAt: string
  expiresOn: string
  storage: string
  perishabilityHint: string
}

const EMPTY_FORM: FormState = {
  name: '', quantity: '', unit: 'piece', cost: '', purchasedAt: '', expiresOn: '', storage: 'pantry', perishabilityHint: '1',
}

export function InventoryClient({ items, referenceDate }: { items: InventoryView[]; referenceDate: string }) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [storageFilter, setStorageFilter] = useState<'all' | 'pantry' | 'refrigerator' | 'freezer'>('all')
  const [sort, setSort] = useState<SortKey>('urgency')

  const [addOpen, setAddOpen] = useState(false)
  const [editItem, setEditItem] = useState<InventoryView | null>(null)
  const [consumeItem, setConsumeItem] = useState<InventoryView | null>(null)
  const [removeTarget, setRemoveTarget] = useState<InventoryView | null>(null)

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    let out = items.filter((i) => (storageFilter === 'all' || i.storage === storageFilter) && (q === '' || i.name.toLowerCase().includes(q)))
    out = [...out].sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name)
      if (sort === 'expiry') {
        const ax = a.expiresOn ?? '9999-99-99'
        const bx = b.expiresOn ?? '9999-99-99'
        return ax.localeCompare(bx)
      }
      // urgency desc, then earliest expiry
      if (b.urgencyScore !== a.urgencyScore) return b.urgencyScore - a.urgencyScore
      return (a.expiresOn ?? '9999-99-99').localeCompare(b.expiresOn ?? '9999-99-99')
    })
    return out
  }, [items, query, storageFilter, sort])

  const attention = items.filter((i) => i.status === 'eligible' && i.urgencyScore >= 33).length

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <div className={styles.search}>
          <label className="srOnly" htmlFor="inv-search">Search ingredients</label>
          <Input id="inv-search" type="search" placeholder="Search ingredients…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className={styles.filters}>
          <label className="srOnly" htmlFor="inv-storage">Filter by storage</label>
          <Select id="inv-storage" value={storageFilter} onChange={(e) => setStorageFilter(e.target.value as typeof storageFilter)}>
            <option value="all">All storage</option>
            <option value="pantry">Pantry</option>
            <option value="refrigerator">Refrigerator</option>
            <option value="freezer">Freezer</option>
          </Select>
          <label className="srOnly" htmlFor="inv-sort">Sort by</label>
          <Select id="inv-sort" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="urgency">Most urgent</option>
            <option value="expiry">Soonest expiry</option>
            <option value="name">Name A–Z</option>
          </Select>
        </div>
        <Button onClick={() => setAddOpen(true)} leadingIcon="＋">Add ingredient</Button>
      </div>

      {items.length > 0 ? (
        <p className={styles.summary} role="status">
          {items.length} {items.length === 1 ? 'ingredient' : 'ingredients'}
          {attention > 0 ? <> · <strong>{attention}</strong> to use soon</> : null}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon="🧺"
          title="No ingredients yet"
          description="Add what's in your kitchen to see what to use first and build budget-aware meals around it."
          action={<Button onClick={() => setAddOpen(true)}>Add your first ingredient</Button>}
        />
      ) : visible.length === 0 ? (
        <EmptyState title="No matches" description="No ingredients match your search and filters." />
      ) : (
        <ul className={styles.list}>
          {visible.map((item) => (
            <li key={item.id} className={styles.item}>
              <div className={styles.itemMain}>
                <div className={styles.itemName}>
                  <span className={styles.urgencyDot} data-tone={urgencyTone(item.urgencyScore)} aria-hidden="true" />
                  <span className={styles.name}>{item.name}</span>
                </div>
                <div className={styles.itemMeta}>
                  <span className={styles.qty}>{item.quantity} {item.unit}</span>
                  <span className={styles.sep} aria-hidden="true">·</span>
                  <span className={styles.storage}>{item.storage}</span>
                </div>
              </div>
              <div className={styles.itemTags}>
                {item.status === 'expired' ? (
                  <Badge tone="danger">Past date</Badge>
                ) : item.status === 'confirm' ? (
                  <Badge tone="amber">Confirm date</Badge>
                ) : (
                  <span className={styles.daysLeft} data-tone={urgencyTone(item.urgencyScore)}>{daysLeftLabel(item)}</span>
                )}
              </div>
              <div className={styles.itemActions}>
                <Button variant="ghost" size="sm" onClick={() => setConsumeItem(item)}>Record use</Button>
                <Button variant="ghost" size="sm" onClick={() => setEditItem(item)}>Edit</Button>
                <Button variant="ghost" size="sm" onClick={() => setRemoveTarget(item)}>Remove</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {addOpen ? (
        <ItemFormModal
          title="Add ingredient"
          initial={{ ...EMPTY_FORM, purchasedAt: referenceDate }}
          mode="create"
          onClose={() => setAddOpen(false)}
          onDone={() => { setAddOpen(false); router.refresh() }}
        />
      ) : null}

      {editItem ? (
        <ItemFormModal
          title={`Edit ${editItem.name}`}
          mode="edit"
          itemId={editItem.id}
          initial={{
            name: editItem.name,
            quantity: String(editItem.quantity),
            unit: editItem.unit,
            cost: editItem.cost ? String(editItem.cost) : '',
            purchasedAt: editItem.purchasedAt ?? '',
            expiresOn: editItem.expiresOn ?? '',
            storage: editItem.storage,
            perishabilityHint: String(editItem.perishabilityHint),
          }}
          onClose={() => setEditItem(null)}
          onDone={() => { setEditItem(null); router.refresh() }}
        />
      ) : null}

      {consumeItem ? (
        <ConsumeModal
          item={consumeItem}
          onClose={() => setConsumeItem(null)}
          onDone={() => { setConsumeItem(null); router.refresh() }}
        />
      ) : null}

      {removeTarget ? (
        <RemoveModal
          item={removeTarget}
          onClose={() => setRemoveTarget(null)}
          onDone={() => { setRemoveTarget(null); router.refresh() }}
        />
      ) : null}
    </div>
  )
}

// ---- Add / edit form ----
function ItemFormModal({
  title, initial, mode, itemId, onClose, onDone,
}: {
  title: string
  initial: FormState
  mode: 'create' | 'edit'
  itemId?: number
  onClose: () => void
  onDone: () => void
}) {
  const [form, setForm] = useState<FormState>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  function set<K extends keyof FormState>(k: K, v: string) {
    setForm((f) => ({ ...f, [k]: v }))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErrors({})
    setFormError(null)

    const local: Record<string, string> = {}
    if (!form.name.trim()) local.name = 'Required'
    if (mode === 'create') {
      const q = Number(form.quantity)
      if (form.quantity === '' || !Number.isFinite(q) || q < 0) local.quantity = 'Enter a non-negative number'
    }
    if (form.cost !== '' && (!Number.isFinite(Number(form.cost)) || Number(form.cost) < 0)) local.cost = 'Enter a non-negative amount'
    if (form.purchasedAt && form.expiresOn && form.expiresOn < form.purchasedAt) local.expiresOn = 'Expiry cannot be before purchase'
    if (Object.keys(local).length > 0) { setErrors(local); return }

    setBusy(true)
    const common = {
      name: form.name.trim(),
      cost: form.cost === '' ? undefined : Number(form.cost),
      purchasedAt: form.purchasedAt === '' ? null : form.purchasedAt,
      expiresOn: form.expiresOn === '' ? null : form.expiresOn,
      storage: form.storage,
      perishabilityHint: Number(form.perishabilityHint),
    }
    const res = mode === 'create'
      ? await createInventoryAction({ ...common, quantity: Number(form.quantity), unit: form.unit })
      : await updateInventoryAction(itemId!, common)
    setBusy(false)
    if (res.ok) { onDone(); return }
    if (res.error?.fields) setErrors(res.error.fields)
    setFormError(res.error?.message ?? 'Could not save the ingredient.')
  }

  return (
    <Modal open title={title} onClose={onClose}>
      <form className={styles.form} onSubmit={submit} noValidate>
        <Field label="Name" error={errors.name}>
          {({ id, describedBy, invalid }) => (
            <Input id={id} aria-describedby={describedBy} invalid={invalid} value={form.name} onChange={(e) => set('name', e.target.value)} autoFocus />
          )}
        </Field>

        {mode === 'create' ? (
          <div className={styles.formRow}>
            <Field label="Quantity" error={errors.quantity}>
              {({ id, describedBy, invalid }) => (
                <Input id={id} aria-describedby={describedBy} invalid={invalid} type="number" min="0" step="0.001" inputMode="decimal" value={form.quantity} onChange={(e) => set('quantity', e.target.value)} />
              )}
            </Field>
            <Field label="Unit">
              {({ id }) => (
                <Select id={id} value={form.unit} onChange={(e) => set('unit', e.target.value)}>
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </Select>
              )}
            </Field>
          </div>
        ) : (
          <p className={styles.immutableNote} role="note">
            Quantity ({form.quantity} {form.unit}) changes only by recording use — this keeps your
            consumption history accurate. Use “Record use” to decrement it.
          </p>
        )}

        <div className={styles.formRow}>
          <Field label="Purchased" error={errors.purchasedAt} hint="Optional">
            {({ id, describedBy, invalid }) => (
              <Input id={id} aria-describedby={describedBy} invalid={invalid} type="date" value={form.purchasedAt} onChange={(e) => set('purchasedAt', e.target.value)} />
            )}
          </Field>
          <Field label="Expiry (confirmed)" error={errors.expiresOn} hint="Optional — a confirmed date improves urgency">
            {({ id, describedBy, invalid }) => (
              <Input id={id} aria-describedby={describedBy} invalid={invalid} type="date" value={form.expiresOn} onChange={(e) => set('expiresOn', e.target.value)} />
            )}
          </Field>
        </div>

        <div className={styles.formRow}>
          <Field label="Storage">
            {({ id }) => (
              <Select id={id} value={form.storage} onChange={(e) => set('storage', e.target.value)}>
                {STORAGES.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Cost (USD)" error={errors.cost} hint="Optional">
            {({ id, describedBy, invalid }) => (
              <Input id={id} aria-describedby={describedBy} invalid={invalid} type="number" min="0" step="0.01" inputMode="decimal" value={form.cost} onChange={(e) => set('cost', e.target.value)} />
            )}
          </Field>
        </div>

        {formError ? <p className={styles.formError} role="alert">{formError}</p> : null}

        <div className={styles.modalActions}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : mode === 'create' ? 'Add ingredient' : 'Save changes'}</Button>
        </div>
      </form>
    </Modal>
  )
}

// ---- Record consumption ----
function ConsumeModal({ item, onClose, onDone }: { item: InventoryView; onClose: () => void; onDone: () => void }) {
  const [quantity, setQuantity] = useState('')
  const [eventType, setEventType] = useState<'used' | 'expired' | 'discarded'>('used')
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null); setFieldError(null)
    const q = Number(quantity)
    if (quantity === '' || !Number.isFinite(q) || q <= 0) { setFieldError('Enter a quantity greater than zero'); return }
    if (q > item.quantity) { setFieldError(`You only have ${item.quantity} ${item.unit}`); return }
    setBusy(true)
    const res = await recordConsumptionAction({ itemId: item.id, eventType, quantity: q, unit: item.unit })
    setBusy(false)
    if (res.ok) { onDone(); return }
    setError(res.error?.message ?? 'Could not record this.')
  }

  return (
    <Modal open title={`Record use · ${item.name}`} onClose={onClose}>
      <form className={styles.form} onSubmit={submit} noValidate>
        <p className={styles.consumeHint}>
          You have <strong>{item.quantity} {item.unit}</strong>. Recording use decrements your
          inventory and keeps a measured history — it is the only way quantity changes.
        </p>
        <div className={styles.formRow}>
          <Field label={`Quantity used (${item.unit})`} error={fieldError ?? undefined}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} aria-describedby={describedBy} invalid={invalid} type="number" min="0" step="0.001" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus />
            )}
          </Field>
          <Field label="What happened">
            {({ id }) => (
              <Select id={id} value={eventType} onChange={(e) => setEventType(e.target.value as typeof eventType)}>
                <option value="used">Used in a meal</option>
                <option value="expired">Expired</option>
                <option value="discarded">Discarded</option>
              </Select>
            )}
          </Field>
        </div>
        {error ? <p className={styles.formError} role="alert">{error}</p> : null}
        <div className={styles.modalActions}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Recording…' : 'Record'}</Button>
        </div>
      </form>
    </Modal>
  )
}

// ---- Remove ----
function RemoveModal({ item, onClose, onDone }: { item: InventoryView; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function confirm() {
    setError(null)
    setBusy(true)
    const res = await removeInventoryAction(item.id)
    setBusy(false)
    if (res.ok) { onDone(); return }
    setError(res.error?.message ?? 'Could not remove the item.')
  }

  return (
    <Modal open title={`Remove ${item.name}?`} onClose={onClose}>
      <p className={styles.removeText}>
        This permanently removes <strong>{item.name}</strong> from your inventory. If it has
        recorded consumption history, record what happened to it instead so your history stays intact.
      </p>
      {error ? <p className={styles.formError} role="alert">{error}</p> : null}
      <div className={styles.modalActions}>
        <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
        <Button variant="danger" onClick={confirm} disabled={busy}>{busy ? 'Removing…' : 'Remove'}</Button>
      </div>
    </Modal>
  )
}
