'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardHeader } from '../../../components/ui/Card.tsx'
import { Badge } from '../../../components/ui/Badge.tsx'
import { Button } from '../../../components/ui/Button.tsx'
import { Modal } from '../../../components/ui/Modal.tsx'
import { Field, Input } from '../../../components/ui/Field.tsx'
import { EmptyState } from '../../../components/ui/EmptyState.tsx'
import {
  seedStarterRecipesAction,
  generatePlanAction,
  createDraftPlanAction,
  confirmPlanAction,
  replanPreviewAction,
  acceptReplanAction,
  completeMealAction,
} from './actions.ts'
import styles from './planner.module.css'

export interface PlannerState {
  budgetPeriod: 'weekly' | 'monthly'
  budgetAmount: number
  periodStart: string
  periodEnd: string
  recipeCount: number
  inventoryCount: number
  inventory: Array<{ id: number; name: string; quantity: number; unit: string }>
  completedDates: string[]
  active: { planId: number; version: number } | null
  activeEntries: Array<{ id: number; planDate: string; recipeId: number; recipeTitle: string; urgencyScore: number }>
}

// Shapes mirrored from the proposal the action returns (real engine + DB data).
interface AllocationLine { displayName: string; allocatedQuantity: number; batchUnit: string }
interface Shortfall { displayName: string; missingQuantity: number; requirementUnit: string }
interface SlotDecision {
  slotId: string | number
  date: string
  chosenRecipeId: number | null
  allocationLines: AllocationLine[]
  shortfalls: Shortfall[]
  purchaseDollarsString: string | null
  hasUnpricedPurchase: boolean
  urgencyUtil: number
}
interface RecipeDetail {
  recipeId: number
  title: string
  prepMinutes: number
  servings: number | null
  instructions: string | null
  ingredients: Array<{ name: string; quantity: number; unit: string }>
}
interface ShoppingLine { displayName: string; quantity: number; unit: string; estimatedCostDollarsString: string | null }
interface Budget {
  budgetCapDollars: number
  recordedSpendDollars: number
  remainingBudgetDollars: number
  projectedPurchasesDollarsString: string | null
  projectedRemainingDollars: number | null
}
interface Proposal {
  plan: {
    requiresConfirmation: boolean
    optimalWithinBounds: boolean
    slotDecisions: SlotDecision[]
    totalPurchaseDollarsString: string | null
    withinBudget: boolean
  }
  basis: { activePlanVersion: number | null; inputsHash: string; referenceDate: string }
  options: unknown
  recipes: Record<number, RecipeDetail>
  budget: Budget
  shoppingList: ShoppingLine[]
}

interface ReplanResultView {
  diffs: Array<{ slotId: string | number; date: string; change: string; previousRecipeId: number | null; proposedRecipeId: number | null; reasons: string[] }>
  retainedCount: number
  replacedCount: number
  removedCount: number
  addedCount: number
  warnings: string[]
}

function money(s: string | number | null): string {
  if (s === null) return '—'
  return Number(s).toLocaleString(undefined, { style: 'currency', currency: 'USD' })
}
function qty(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(n < 1 ? 3 : 2).replace(/\.?0+$/, '')
}
function dateLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

// Truthful, human-readable explanation derived from the slot's ACTUAL engine
// result — not the raw engine string. States what was chosen, what it uses from
// inventory, and what must be purchased. For an unfilled slot the wording is
// honest about whether the search was COMPLETE: only when the search was
// exhaustive (optimalWithinBounds) can we say no fill exists; otherwise a fill
// may exist but was not found within the search bound.
function slotExplanation(d: SlotDecision, recipe: RecipeDetail | undefined, optimalWithinBounds: boolean): string {
  if (d.chosenRecipeId === null) {
    return optimalWithinBounds
      ? 'No recipe fits here within your remaining budget, inventory, and dietary preferences.'
      : 'No recipe was placed here within the search limit — a workable option may still exist. Try regenerating, adding inventory, or adjusting your budget.'
  }
  const name = recipe?.title ?? 'This meal'
  const used = d.allocationLines.length
  const buy = d.shortfalls.length
  const parts: string[] = []
  if (used > 0) parts.push(`uses ${used} ingredient${used === 1 ? '' : 's'} already in your kitchen`)
  if (buy > 0) {
    if (d.hasUnpricedPurchase) parts.push(`needs ${buy} ingredient${buy === 1 ? '' : 's'} bought (some prices unknown — confirm before buying)`)
    else parts.push(`needs ${buy} ingredient${buy === 1 ? '' : 's'} bought (${money(d.purchaseDollarsString)})`)
  }
  if (parts.length === 0) return `${name} is fully covered by your current inventory.`
  return `${name} ${parts.join(', and ')}.`
}

export function PlannerClient({ state }: { state: PlannerState }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [replanView, setReplanView] = useState<{ result: ReplanResultView; recipes: Record<number, RecipeDetail> } | null>(null)
  const [completeFor, setCompleteFor] = useState<PlannerState['activeEntries'][number] | null>(null)
  const completed = new Set(state.completedDates)

  async function onSeed() {
    setBusy('seed'); setError(null)
    const res = await seedStarterRecipesAction()
    setBusy(null)
    if (res.ok) router.refresh(); else setError(res.error?.message ?? 'Could not add starter recipes.')
  }

  async function onGenerate() {
    setBusy('generate'); setError(null); setProposal(null)
    const res = await generatePlanAction()
    setBusy(null)
    if (res.ok && res.data) setProposal(res.data as unknown as Proposal)
    else setError(res.error?.message ?? 'Could not generate a plan.')
  }

  async function onConfirm() {
    if (!proposal) return
    setBusy('confirm'); setError(null)
    const draft = await createDraftPlanAction(state.budgetAmount)
    if (!draft.ok || !draft.data) { setBusy(null); setError(draft.error?.message ?? 'Could not create the plan.'); return }
    const entries = proposal.plan.slotDecisions
      .filter((d) => d.chosenRecipeId !== null)
      .map((d) => ({ planDate: d.date, recipeId: Number(d.chosenRecipeId), urgencyScore: 1.0 }))
    const res = await confirmPlanAction({
      planId: draft.data.planId, expectedVersion: draft.data.version,
      generateOptions: proposal.options as never, entries, basis: proposal.basis,
    })
    setBusy(null)
    if (res.ok) { setProposal(null); router.refresh() } else setError(res.error?.message ?? 'Could not confirm the plan.')
  }

  async function onReplanPreview(skipSlotId?: string) {
    setBusy('replan'); setError(null)
    const res = await replanPreviewAction(skipSlotId)
    setBusy(null)
    if (res.ok && res.data) {
      const d = res.data as unknown as { result: ReplanResultView; recipes?: Record<number, RecipeDetail> }
      setReplanView({ result: d.result, recipes: d.recipes ?? {} })
    } else setError(res.error?.message ?? 'Could not preview a replan.')
  }

  async function onAcceptReplan() {
    if (!state.active) return
    setBusy('accept'); setError(null)
    const res = await acceptReplanAction(state.active.version)
    setBusy(null)
    if (res.ok) { setReplanView(null); router.refresh() } else setError(res.error?.message ?? 'Could not update the plan.')
  }

  // ---- Onboarding ----
  if (state.recipeCount === 0) {
    return (
      <>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <EmptyState
          icon="📖"
          title="Add a starter recipe catalog"
          description="Get a curated set of affordable meals (vegetarian, vegan, and more) with estimated ingredient prices, so you can generate your first plan right away. You can edit or remove any of them, and add your own."
          action={<Button onClick={onSeed} disabled={busy === 'seed'}>{busy === 'seed' ? 'Adding…' : 'Add starter recipes'}</Button>}
        />
      </>
    )
  }

  // ---- Active plan view ----
  if (state.active) {
    return (
      <div className={styles.stack}>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <Card>
          <CardHeader
            title="Your active plan"
            subtitle={`Version ${state.active.version} · ${state.activeEntries.length} ${state.activeEntries.length === 1 ? 'meal' : 'meals'}`}
            action={<Badge tone="forest">Active</Badge>}
          />
          {state.activeEntries.length === 0 ? (
            <p className={styles.muted}>No meals in this plan.</p>
          ) : (
            <ul className={styles.mealList}>
              {[...state.activeEntries].sort((a, b) => a.planDate.localeCompare(b.planDate)).map((e) => {
                const cooked = completed.has(e.planDate)
                return (
                  <li key={e.id} className={styles.meal}>
                    <div>
                      <span className={styles.mealDate}>{dateLabel(e.planDate)}</span>
                      <span className={styles.mealName}>{e.recipeTitle}</span>
                    </div>
                    <div className={styles.mealButtons}>
                      {cooked ? (
                        <Badge tone="sage" dot>Cooked</Badge>
                      ) : (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => setCompleteFor(e)}>Mark cooked</Button>
                          <Button variant="ghost" size="sm" onClick={() => onReplanPreview(String(e.planDate))} disabled={busy === 'replan'}>Skip</Button>
                        </>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          <div className={styles.planActions}>
            <Button variant="secondary" onClick={() => onReplanPreview()} disabled={busy === 'replan'}>
              {busy === 'replan' ? 'Checking…' : 'Preview a replan'}
            </Button>
          </div>
          <p className={styles.note}>
            Marking a meal cooked records what you used from inventory (consumption history is kept and never
            deducted twice). It does not record any spending — grocery spending is tracked separately on the dashboard.
          </p>
        </Card>

        {replanView ? (
          <ReplanPreview
            view={replanView}
            busy={busy === 'accept'}
            onAccept={onAcceptReplan}
            onDismiss={() => setReplanView(null)}
          />
        ) : null}

        {completeFor && state.active ? (
          <CompleteMealModal
            entry={completeFor}
            planId={state.active.planId}
            inventory={state.inventory}
            onClose={() => setCompleteFor(null)}
            onDone={() => { setCompleteFor(null); router.refresh() }}
          />
        ) : null}
      </div>
    )
  }

  // ---- Proposal review ----
  if (proposal) {
    const p = proposal.plan
    const slots = [...p.slotDecisions].sort((a, b) => a.date.localeCompare(b.date))
    const b = proposal.budget
    return (
      <div className={styles.stack}>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}

        <Card>
          <CardHeader title="Budget for this plan" subtitle="Measured and projected, kept separate" />
          <div className={styles.budgetGrid}>
            <div className={styles.budgetCell}>
              <span className={styles.budgetLabel}>Recorded spent <Badge tone="sage">Measured</Badge></span>
              <span className={styles.budgetValue}>{money(b.recordedSpendDollars)}</span>
            </div>
            <div className={styles.budgetCell}>
              <span className={styles.budgetLabel}>Remaining budget</span>
              <span className={styles.budgetValue}>{money(b.remainingBudgetDollars)}</span>
              <span className={styles.budgetSub}>of {money(b.budgetCapDollars)} cap · used for planning</span>
            </div>
            <div className={styles.budgetCell}>
              <span className={styles.budgetLabel}>Projected purchases <Badge tone="amber">Projected</Badge></span>
              <span className={styles.budgetValue}>{money(p.totalPurchaseDollarsString)}</span>
            </div>
            <div className={styles.budgetCell}>
              <span className={styles.budgetLabel}>Projected remaining <Badge tone="amber">Projected</Badge></span>
              <span className={styles.budgetValue}>{b.projectedRemainingDollars === null ? '—' : money(b.projectedRemainingDollars)}</span>
              {b.projectedRemainingDollars !== null && b.projectedRemainingDollars < 0 ? <span className={styles.budgetWarn}>over remaining budget</span> : null}
            </div>
          </div>
          {!p.optimalWithinBounds ? <p className={styles.note}>The search was bounded; this is the best plan found, not a guaranteed optimum.</p> : null}
          {p.requiresConfirmation ? <p className={styles.note}>Some purchases have unknown prices and need confirmation before buying — they are not counted as free.</p> : null}
        </Card>

        <Card>
          <CardHeader title="Meals" subtitle="In date order, including any that could not be filled" action={<Badge tone="amber">Projected</Badge>} />
          <ul className={styles.mealList}>
            {slots.map((d) => {
              const recipe = d.chosenRecipeId !== null ? proposal.recipes[d.chosenRecipeId] : undefined
              return (
                <li key={String(d.slotId)} className={`${styles.meal} ${d.chosenRecipeId === null ? styles.mealUnfilled : ''}`}>
                  <div className={styles.mealFull}>
                    <div className={styles.mealHead}>
                      <span className={styles.mealDate}>{dateLabel(d.date)}</span>
                      <span className={styles.mealName}>{recipe ? recipe.title : 'Not filled'}</span>
                      {recipe ? (
                        <span className={styles.mealMeta}>
                          {recipe.servings ? `${recipe.servings} servings · ` : ''}{recipe.prepMinutes} min
                        </span>
                      ) : null}
                    </div>
                    <p className={styles.mealExplain}>{slotExplanation(d, recipe, p.optimalWithinBounds)}</p>
                    {recipe && d.allocationLines.length > 0 ? (
                      <p className={styles.mealLine}><strong>From your kitchen:</strong> {d.allocationLines.map((a) => `${qty(a.allocatedQuantity)} ${a.batchUnit} ${a.displayName}`).join(', ')}</p>
                    ) : null}
                    {recipe && d.shortfalls.length > 0 ? (
                      <p className={styles.mealLine}><strong>To buy:</strong> {d.shortfalls.map((s) => `${qty(s.missingQuantity)} ${s.requirementUnit} ${s.displayName}`).join(', ')}</p>
                    ) : null}
                    {recipe?.instructions ? <details className={styles.recipeDetails}><summary>Recipe</summary><p>{recipe.instructions}</p></details> : null}
                  </div>
                  <div className={styles.mealSide}>
                    {d.chosenRecipeId === null ? null : d.hasUnpricedPurchase ? <Badge tone="amber">price unknown</Badge> : d.purchaseDollarsString && Number(d.purchaseDollarsString) > 0 ? <span className={styles.mealCost}>buy {money(d.purchaseDollarsString)}</span> : <span className={styles.mealCost}>from inventory</span>}
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>

        {proposal.shoppingList.length > 0 ? (
          <Card>
            <CardHeader title="Shopping list" subtitle="Estimated quantities and costs across the whole plan" action={<Badge tone="amber">Estimated</Badge>} />
            <ul className={styles.shopList}>
              {proposal.shoppingList.map((l) => (
                <li key={`${l.displayName}-${l.unit}`} className={styles.shopItem}>
                  <span className={styles.shopName}>{qty(l.quantity)} {l.unit} {l.displayName}</span>
                  <span className={styles.shopCost}>{l.estimatedCostDollarsString === null ? <Badge tone="amber">price unknown</Badge> : money(l.estimatedCostDollarsString)}</span>
                </li>
              ))}
            </ul>
            <p className={styles.note}>Estimates, not live prices. Items marked “price unknown” are not counted in the totals.</p>
          </Card>
        ) : null}

        <div className={styles.planActions}>
          <Button variant="ghost" onClick={() => setProposal(null)} disabled={busy === 'confirm'}>Discard</Button>
          {slots.some((d) => d.chosenRecipeId !== null) ? (
            <Button onClick={onConfirm} disabled={busy === 'confirm'}>{busy === 'confirm' ? 'Confirming…' : 'Confirm this plan'}</Button>
          ) : null}
        </div>
        {!slots.some((d) => d.chosenRecipeId !== null) ? (
          <p className={styles.note}>No meals could be filled with your current inventory, recipes, and remaining budget. Add ingredients or adjust your budget, then try again.</p>
        ) : null}
      </div>
    )
  }

  // ---- Ready to generate ----
  return (
    <div className={styles.stack}>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      <Card>
        <CardHeader title="Generate a plan" subtitle="Budget-aware, built around what expires first" />
        <p className={styles.muted}>
          {state.recipeCount} recipe{state.recipeCount === 1 ? '' : 's'} available
          {state.inventoryCount > 0 ? <> · {state.inventoryCount} ingredient{state.inventoryCount === 1 ? '' : 's'} in your kitchen</> : ' · no inventory yet'}.
        </p>
        <div className={styles.planActions}>
          <Button onClick={onGenerate} disabled={busy === 'generate'}>{busy === 'generate' ? 'Generating…' : 'Generate plan'}</Button>
        </div>
        <p className={styles.note}>
          Generating is a preview — nothing is saved until you confirm. Prices shown are estimates, not live
          market prices, and urgency is an estimate, not a food-safety guarantee.
        </p>
      </Card>
    </div>
  )
}

// Read-only replan preview shown before explicit acceptance.
function ReplanPreview({ view, busy, onAccept, onDismiss }: {
  view: { result: ReplanResultView; recipes: Record<number, RecipeDetail> }
  busy: boolean
  onAccept: () => void
  onDismiss: () => void
}) {
  const { result, recipes } = view
  const name = (id: number | null) => (id !== null && recipes[id] ? recipes[id].title : id === null ? '—' : `recipe ${id}`)
  const changed = result.diffs.filter((d) => d.change !== 'retained' && d.change !== 'lockedPast')
  return (
    <Card>
      <CardHeader title="Proposed changes" subtitle="Review before accepting — nothing is applied yet" action={<Badge tone="amber">Preview</Badge>} />
      <p className={styles.muted}>
        {result.retainedCount} kept · {result.replacedCount} changed · {result.addedCount} added · {result.removedCount} removed
      </p>
      {changed.length === 0 ? (
        <p className={styles.muted}>No changes to the remaining days — your current plan still fits.</p>
      ) : (
        <ul className={styles.mealList}>
          {changed.map((d) => (
            <li key={String(d.slotId)} className={styles.meal}>
              <div className={styles.mealFull}>
                <div className={styles.mealHead}>
                  <span className={styles.mealDate}>{dateLabel(d.date)}</span>
                  <span className={styles.changeTag} data-change={d.change}>{d.change}</span>
                </div>
                <p className={styles.mealLine}>{name(d.previousRecipeId)} → {name(d.proposedRecipeId)}</p>
                {d.reasons.length > 0 ? <p className={styles.mealExplain}>{d.reasons[0]}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {result.warnings.length > 0 ? <p className={styles.note}>{result.warnings[0]}</p> : null}
      <div className={styles.planActions}>
        <Button variant="ghost" onClick={onDismiss} disabled={busy}>Dismiss</Button>
        <Button onClick={onAccept} disabled={busy}>{busy ? 'Applying…' : 'Accept these changes'}</Button>
      </div>
    </Card>
  )
}

// Mark a meal cooked: durable completion + consumption (recorded once, atomic).
function CompleteMealModal({ entry, planId, inventory, onClose, onDone }: {
  entry: PlannerState['activeEntries'][number]
  planId: number
  inventory: PlannerState['inventory']
  onClose: () => void
  onDone: () => void
}) {
  const [rows, setRows] = useState<Array<{ itemId: number; quantity: string }>>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function addRow() {
    const first = inventory[0]
    if (first) setRows((r) => [...r, { itemId: first.id, quantity: '' }])
  }
  function setRow(i: number, patch: Partial<{ itemId: number; quantity: string }>) {
    setRows((r) => r.map((row, idx) => (idx === i ? { ...row, ...patch } : row)))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    const consumptions = []
    for (const row of rows) {
      const q = Number(row.quantity)
      const item = inventory.find((it) => it.id === row.itemId)
      if (!item) continue
      if (!Number.isFinite(q) || q <= 0) { setError('Enter a quantity greater than zero for each ingredient.'); return }
      if (q > item.quantity) { setError(`You only have ${item.quantity} ${item.unit} of ${item.name}.`); return }
      consumptions.push({ itemId: row.itemId, quantity: q, unit: item.unit })
    }
    // Completing with no ingredients recorded is allowed (e.g. cooked entirely
    // from items you don't track). It still marks the meal cooked, deducting nothing.
    setBusy(true)
    const res = await completeMealAction({ planId, planDate: entry.planDate, recipeId: entry.recipeId, consumptions })
    setBusy(false)
    if (res.ok) onDone(); else setError(res.error?.message ?? 'Could not record this.')
  }

  return (
    <Modal open title={`Mark cooked · ${entry.recipeTitle}`} onClose={onClose}>
      <form className={styles.completeForm} onSubmit={submit} noValidate>
        <p className={styles.muted}>Record what you used from your kitchen. This updates your inventory and keeps a measured history. It does not record any spending.</p>
        {inventory.length === 0 ? (
          <p className={styles.note}>You have no inventory to record against.</p>
        ) : (
          <>
            {rows.map((row, i) => {
              const item = inventory.find((it) => it.id === row.itemId)
              return (
                <div key={i} className={styles.completeRow}>
                  <select className={styles.completeSelect} value={row.itemId} onChange={(e) => setRow(i, { itemId: Number(e.target.value) })} aria-label="Ingredient">
                    {inventory.map((it) => <option key={it.id} value={it.id}>{it.name} ({it.quantity} {it.unit} left)</option>)}
                  </select>
                  <Field label={`Quantity (${item?.unit ?? ''})`}>
                    {({ id }) => <Input id={id} type="number" min="0" step="0.001" inputMode="decimal" value={row.quantity} onChange={(e) => setRow(i, { quantity: e.target.value })} />}
                  </Field>
                </div>
              )
            })}
            <Button type="button" variant="ghost" size="sm" onClick={addRow}>＋ Add ingredient used</Button>
          </>
        )}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <div className={styles.planActions}>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Recording…' : 'Mark cooked'}</Button>
        </div>
      </form>
    </Modal>
  )
}
