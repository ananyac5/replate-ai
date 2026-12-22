import type {
  CandidateRecipe,
  ConfirmedInventoryBatch,
  OptimizedPlan,
  OptimizerProfile,
  OptimizerSlot,
} from '../optimizer/index.ts'
import type { Unit } from '../allocation/units.ts'

export interface PreviousAssignment {
  slotId: string | number
  recipeId: string | number | null
}

export interface PreviousPlan {
  planVersion: number
  slots: OptimizerSlot[]
  assignments: PreviousAssignment[]
}

// Locked, measured. Carries NO inventory deltas: completed-meal consumption is
// already reflected in the snapshot quantities (single-channel accounting).
export interface CompletedOutcome {
  slotId: string | number
  actualSpendDollarsString: string | null
}

// A snapshot batch may optionally carry the fields the urgency engine needs to
// recompute scores (storage, perishabilityHint, purchasedAt). When present, the
// replanner recomputes the full urgency projection against the current reference
// date; when absent it still recomputes the date-driven fields (expired,
// daysLeft, eligibility) so stale eligibility is never reused.
export interface ReplanInventoryBatch extends ConfirmedInventoryBatch {
  storage?: 'pantry' | 'refrigerator' | 'freezer'
  perishabilityHint?: 0 | 1 | 2 | 3
  purchasedAt?: string | null
}

// Authoritative inventory boundary. Quantities are already net of all
// consumption up to and including this snapshot. processedEventIds (with their
// payload fingerprints) record which events have already been folded in.
export interface InventorySnapshot {
  snapshotVersion: number
  processedEvents: ProcessedEventRecord[]
  batches: ReplanInventoryBatch[]
}

export interface ProcessedEventRecord {
  eventId: string
  fingerprint: string // canonical payload fingerprint for conflict detection
}

export type ReplanEvent =
  | { kind: 'inventoryAdded'; eventId: string; occurredAt: string; batch: ConfirmedInventoryBatch }
  | { kind: 'consumption'; eventId: string; occurredAt: string; itemId: string | number; quantity: number; unit: Unit | string }
  | { kind: 'mealSkipped'; eventId: string; occurredAt: string; slotId: string | number }
  | { kind: 'budgetChanged'; eventId: string; occurredAt: string; newBudgetDollars: number }
  | { kind: 'dietaryChanged'; eventId: string; occurredAt: string; constraints: string[] }
  | { kind: 'urgencyChanged'; eventId: string; occurredAt: string }

export interface PriorReplanState {
  // Carried forward from a previous ReplanResult.authoritativeState so skipped
  // slots and last-change ordering survive across separate replan calls.
  skippedSlotIds?: Array<string | number>
  lastBudgetChangeAt?: string | null
  lastDietaryChangeAt?: string | null
  lastBudgetEventId?: string | null
  lastDietaryEventId?: string | null
}

export interface ReplanInput {
  previousPlan: PreviousPlan
  completedOutcomes: CompletedOutcome[]
  otherActualSpendDollarsString: string | null
  snapshot: InventorySnapshot
  profile: OptimizerProfile
  candidateRecipes: CandidateRecipe[]
  priceBook: { entries: Array<{ ingredientKey: string; unit: Unit; pricePerUnitDollars: number }> }
  events: ReplanEvent[]
  referenceDate: string
  rescheduleSkipped?: boolean
  nodeCap?: number
  priorState?: PriorReplanState
}

export type SlotChange = 'retained' | 'replaced' | 'removed' | 'added' | 'lockedPast'

export interface SlotDiff {
  slotId: string | number
  date: string
  change: SlotChange
  previousRecipeId: string | number | null
  proposedRecipeId: string | number | null
  reasons: string[]
  incompleteDueToSearchCap: boolean
  evidenceSource: 'proposedDecision' | 'pinnedEvaluation' | 'event' | 'none'
}

export interface AuthoritativeState {
  snapshotVersion: number
  currentInventory: ReplanInventoryBatch[]
  profile: OptimizerProfile
  skippedSlotIds: Array<string | number>
  nextProcessedEvents: ProcessedEventRecord[]
  lastBudgetChangeAt: string | null
  lastDietaryChangeAt: string | null
  lastBudgetEventId: string | null
  lastDietaryEventId: string | null
}

export interface ReplanResult {
  proposedPlan: OptimizedPlan
  lockedSlots: Array<{ slotId: string | number; date: string; recipeId: string | number | null }>
  unrecordedElapsedSlots: Array<{ slotId: string | number; date: string; recipeId: string | number | null }>
  skippedSlots: Array<{ slotId: string | number; date: string }>
  diffs: SlotDiff[]
  remainingBudgetDollarsString: string | null
  remainingBudgetKnown: boolean
  lockedSpendDollarsString: string | null
  overspent: boolean
  overspendDollarsString: string | null
  // True when overspend is a confirmed MINIMUM derived from the known lower
  // bound while the exact total actual spend remains unknown.
  overspendIsMinimum: boolean
  withinBudgetOverall: boolean
  retainedCount: number
  replacedCount: number
  removedCount: number
  addedCount: number
  stabilityApplied: boolean
  appliedEventIds: string[]
  conflictingEventIds: string[]
  supersededEventIds: string[]
  // Total candidate evaluations consumed from the one shared allowance, across
  // the main optimization and all pinned explanation evaluations.
  totalNodesEvaluated: number
  authoritativeState: AuthoritativeState
  projected: {
    urgencyUtil: number
    savingsDollarsString: string | null
    savingsComplete: boolean
    wastePreventedEstimate: { batchesFullyConsumed: number; note: string }
  }
  measuredNote: string
  warnings: string[]
  explanation: string
}
