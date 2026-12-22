import type { Unit } from './units.ts'

export interface RecipeIngredientRequirement {
  requirementId?: string | number
  name: string
  quantity: number
  unit: Unit | string
}

export interface Recipe {
  recipeId: string | number
  title: string
  ingredients: RecipeIngredientRequirement[]
}

export interface MealSlot {
  slotId: string | number
  date: string
  recipeId: string | number
  servings?: number
}

export interface UrgencyProjection {
  score: number
  eligible: boolean
  requiresConfirmation: boolean
  expired: boolean
  daysLeft?: number | null
}

export interface InventoryBatch {
  itemId: string | number
  ingredientName: string
  quantity: number
  unit: Unit | string
  urgency: UrgencyProjection
}

export interface AllocationLine {
  slotId: string | number
  recipeId: string | number
  requirementId: string
  ingredientKey: string
  displayName: string
  batchItemId: string | number
  allocatedQuantity: number
  batchUnit: Unit
  urgencyScoreAtAllocation: number
  explanation: string
}

export type ShortfallReason =
  | 'noInventoryNamed'
  | 'insufficientQuantity'
  | 'incompatibleUnits'
  | 'invalidRequirement'
  | 'invalidInput'

export interface AllocationShortfall {
  slotId: string | number
  recipeId: string | number
  requirementId: string
  ingredientKey: string
  displayName: string
  requiredQuantity: number
  requirementUnit: string
  missingQuantity: number
  // Exact unmet demand as a "num/den" fraction in the ingredient family's base
  // unit (grams, millilitres, teaspoons, or the count unit itself). Lets callers
  // price the exact residual rather than the three-decimal-floored missingQuantity.
  exactResidual: string
  reason: ShortfallReason
  matchedBatchItemIds: Array<string | number>
  explanation: string
}

export interface SimulatedBalance {
  itemId: string | number
  ingredientKey: string
  originalQuantity: number
  unit: Unit
  allocatedTotal: number
  remainingQuantity: number
  remainderNote?: string
}

export interface RequirementStatus {
  requirementId: string
  ingredientKey: string
  displayName: string
  requiredQuantity: number
  requirementUnit: string
  satisfiedQuantity: number
  fullySatisfied: boolean
  exactResidual: string
  shortfallReason?: ShortfallReason
}

export interface SlotAllocationStatus {
  slotId: string | number
  recipeId: string | number
  date: string
  valid: boolean
  fullySatisfied: boolean
  lineCount: number
  shortfallCount: number
  requirements: RequirementStatus[]
}

export interface RecipeAllocationStatus {
  recipeId: string | number
  slotIds: Array<string | number>
  fullySatisfied: boolean
  shortfallCount: number
  totalAllocatedLines: number
}

export interface AllocationResult {
  lines: AllocationLine[]
  shortfalls: AllocationShortfall[]
  balances: SimulatedBalance[]
  perSlot: SlotAllocationStatus[]
  perRecipe: RecipeAllocationStatus[]
  warnings: string[]
}