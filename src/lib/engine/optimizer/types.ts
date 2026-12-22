import type {
  AllocationLine,
  AllocationShortfall,
  InventoryBatch,
  Recipe,
  SimulatedBalance,
} from '../allocation/index.ts'
import type { Unit } from '../allocation/units.ts'

export type BudgetPeriod = 'weekly' | 'monthly'

export interface OptimizerProfile {
  budgetAmount: number
  budgetPeriod: BudgetPeriod
  householdSize: number
  dietaryConstraints: string[]
}

// An optimizer slot is unassigned: no recipeId is required before optimization.
export interface OptimizerSlot {
  slotId: string | number
  date: string
  servings?: number
}

export type DietaryCompatibility = 'conflicting' | 'compatible' | 'unknown'

export interface CandidateRecipe extends Omit<Recipe, 'recipeId'> {
  recipeId: string | number
  // Tags the recipe conflicts with (e.g. 'vegan' recipe conflicts with nothing;
  // a 'contains-dairy' tag conflicts with a 'dairy-free' constraint).
  conflictsWith?: string[]
  // Constraints the recipe explicitly declares itself compatible with.
  compatibleWith?: string[]
  costPerServingDollars?: number | null
}

export interface PriceBookEntry {
  ingredientKey: string
  unit: Unit
  pricePerUnitDollars: number
}

export interface PriceBook {
  entries: PriceBookEntry[]
}

export interface OptimizerInput {
  profile: OptimizerProfile
  slots: OptimizerSlot[]
  candidateRecipes: CandidateRecipe[]
  inventory: ConfirmedInventoryBatch[]
  priceBook: PriceBook
  referenceDate: string
  planHorizonDays?: number
  nodeCap?: number
  // Optional, backward-compatible stability hint: a map of slotId -> recipeId
  // representing the previous plan's assignment. Consulted ONLY as a tie-break
  // strictly after feasibility, coverage, urgency, and spend, and before the
  // deterministic id ordering. Absent, the optimizer behaves exactly as before.
  stabilityHint?: Record<string, string | number>
}

// Inventory for the optimizer must carry a confirmed expiry date so the
// per-slot date gate can apply; batches are otherwise the allocation batch.
export interface ConfirmedInventoryBatch extends InventoryBatch {
  expiresOn: string
}

export interface RejectedRecipe {
  recipeId: string | number
  reason: string
  dietary?: DietaryCompatibility
}

export interface SlotDecision {
  slotId: string | number
  date: string
  chosenRecipeId: string | number | null
  rejectedRecipes: RejectedRecipe[]
  allocationLines: AllocationLine[]
  shortfalls: AllocationShortfall[]
  purchaseDollarsString: string | null
  hasUnpricedPurchase: boolean
  urgencyUtil: number
  explanation: string
}

export interface OptimizedPlan {
  feasible: boolean
  requiresConfirmation: boolean
  slotDecisions: SlotDecision[]
  totalPurchaseDollarsString: string | null
  budgetDollarsString: string
  withinBudget: boolean
  projectedUrgencyUtil: number
  projectedSavingsDollarsString: string | null
  projectedSavingsComplete: boolean
  wastePreventedEstimate: { batchesFullyConsumed: number; note: string }
  balances: SimulatedBalance[]
  optimalWithinBounds: boolean
  searchExhausted: boolean
  nodesEvaluated: number
  confirmationAlternatives: SlotDecision[]
  // True only when a stabilityHint was supplied AND the winning assignment
  // retained a hinted slot that the deterministic id tie-break alone would have
  // changed — i.e. retention demonstrably affected the winner. False when no hint
  // was given or retention made no difference.
  stabilityApplied: boolean
  warnings: string[]
  explanation: string
}
