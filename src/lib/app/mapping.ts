// Pure mapping from database row shapes into the engine's input contracts.
// No SDK, no server-only: unit-testable in isolation. The engine stays
// unchanged; this is the only place that knows both the table columns and the
// engine types, so a schema or engine change is adapted here, not in either.

import type {
  CandidateRecipe,
  ConfirmedInventoryBatch,
  OptimizerProfile,
} from '../engine/optimizer/index.ts'
import type { UrgencyInput } from '../engine/urgency/index.ts'
import type { Unit } from '../engine/allocation/units.ts'
import { computeUrgencyBatch } from '../engine/urgency/index.ts'

// ---- DB row shapes (the columns the services select) ----

export interface ProfileRow {
  budget_amount: number
  budget_period: 'weekly' | 'monthly'
  household_size: number
  dietary_constraints: string[]
}

export interface RecipeRow {
  id: number
  title: string
  ingredients: Array<{ name: string; quantity: string; unit: string }>
  cost_per_serving: number
  prep_minutes: number
  tags: string[]
  deleted_at: string | null
}

export interface InventoryRow {
  id: number
  name: string
  quantity: number
  unit: string
  cost: number
  purchased_at: string | null
  expires_on: string | null
  storage: 'pantry' | 'refrigerator' | 'freezer'
  perishability_hint: 0 | 1 | 2 | 3
}

// ---- Profile ----

export function toOptimizerProfile(row: ProfileRow): OptimizerProfile {
  return {
    budgetAmount: Number(row.budget_amount),
    budgetPeriod: row.budget_period,
    householdSize: row.household_size,
    dietaryConstraints: Array.isArray(row.dietary_constraints) ? row.dietary_constraints : [],
  }
}

// ---- Recipes ----
// Tags beginning with "conflicts:" declare dietary conflicts; tags beginning
// with "compatible:" declare explicit compatibility. Plain tags are ignored for
// dietary classification (the engine treats an undeclared recipe as 'unknown').
export function toCandidateRecipe(row: RecipeRow): CandidateRecipe {
  const conflictsWith: string[] = []
  const compatibleWith: string[] = []
  for (const t of row.tags ?? []) {
    if (typeof t !== 'string') continue
    if (t.startsWith('conflicts:')) conflictsWith.push(t.slice('conflicts:'.length))
    else if (t.startsWith('compatible:')) compatibleWith.push(t.slice('compatible:'.length))
  }
  return {
    recipeId: row.id,
    title: row.title,
    ingredients: (row.ingredients ?? []).map((ing) => ({
      name: ing.name,
      quantity: Number(ing.quantity),
      unit: ing.unit,
    })),
    conflictsWith: conflictsWith.length ? conflictsWith : undefined,
    compatibleWith: compatibleWith.length ? compatibleWith : undefined,
    // Informational only. The engine never prices purchases from this field; it
    // prices exclusively from OptimizerInput.priceBook. Carrying it here does not
    // affect feasibility or confirmation-required behaviour.
    costPerServingDollars: row.cost_per_serving == null ? null : Number(row.cost_per_serving),
  }
}

export function toCandidateRecipes(rows: RecipeRow[]): CandidateRecipe[] {
  return rows.filter((r) => r.deleted_at == null).map(toCandidateRecipe)
}

// ---- Inventory -> urgency inputs ----

export function toUrgencyInput(row: InventoryRow): UrgencyInput {
  return {
    itemId: row.id,
    name: row.name,
    quantity: Number(row.quantity),
    unit: row.unit,
    expiresOn: row.expires_on,
    purchasedAt: row.purchased_at,
    storage: row.storage,
    perishabilityHint: row.perishability_hint,
  }
}

// ---- Inventory -> optimizer batches ----
// The optimizer needs a CONFIRMED expiry date per batch (its date gate). Items
// without a confirmed expiry cannot be gated and are excluded from automatic
// optimization here (they still appear in urgency's requiresConfirmation bucket
// for the UI). Quantities already net of consumption come straight from the row,
// so inventory is never double-counted.
export function toConfirmedBatches(
  rows: InventoryRow[],
  referenceDate: string,
): { batches: ConfirmedInventoryBatch[]; excludedItemIds: number[] } {
  const urgency = computeUrgencyBatch(rows.map(toUrgencyInput), referenceDate)
  const byId = new Map<string | number, { eligible: boolean }>()
  for (const r of urgency.eligible) byId.set(r.itemId, { eligible: true })

  const batches: ConfirmedInventoryBatch[] = []
  const excludedItemIds: number[] = []
  for (const row of rows) {
    if (row.expires_on == null || !byId.get(row.id)?.eligible) {
      excludedItemIds.push(row.id)
      continue
    }
    const u = urgency.eligible.find((e) => e.itemId === row.id)!
    batches.push({
      itemId: row.id,
      ingredientName: row.name,
      quantity: Number(row.quantity),
      unit: row.unit as Unit,
      expiresOn: row.expires_on,
      urgency: {
        score: u.score,
        eligible: u.eligible,
        requiresConfirmation: u.requiresConfirmation,
        expired: u.expired,
        daysLeft: u.daysLeft ?? null,
      },
    })
  }
  return { batches, excludedItemIds }
}

// Price-book construction lives in ./pricebook.ts (validated, explicitly
// identified entries only). It is intentionally NOT here: a recipe's
// cost_per_serving is informational and must never be turned into an ingredient
// purchase price, or the engine's confirmation-required guarantee for unknown
// purchases would be silently defeated.
