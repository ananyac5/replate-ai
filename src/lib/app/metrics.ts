// Separate measured vs projected metric contracts. These are distinct types on
// purpose: a measured figure comes only from recorded consumption and actual
// grocery spend; a projected figure comes only from the engine's estimates.
// Nothing in this layer lets a projected value stand in for a measured one, or
// vice versa — they are never merged into a single "savings" number.

// PROJECTED: engine estimates for a proposed/active plan. All monetary values
// are decimal-dollar strings (or null when unknown), mirroring the engine's
// own string contract, so no float rounding creeps in.
export interface ProjectedMetrics {
  kind: 'projected'
  planVersion: number
  urgencyUtil: number
  savingsDollarsString: string | null
  // False when a bounded search could not complete the savings calculation.
  savingsComplete: boolean
  wastePreventedEstimate: { batchesFullyConsumed: number; note: string }
  withinBudget: boolean
  budgetDollarsString: string
  totalPurchaseDollarsString: string | null
}

// MEASURED: facts derived from the ledgers. actualSpend is the sum of the
// grocery_spend ledger for the fixed window; consumedValue and wasteValue come
// from consumption_events. `complete` is false when any contributing amount is
// unknown, so a partial measurement is never presented as a total.
export interface MeasuredMetrics {
  kind: 'measured'
  windowAnchor: string
  windowEndInclusive: string
  actualSpendDollarsString: string
  recordedConsumptionEvents: number
  usedValueDollarsString: string
  wastedValueDollarsString: string
  complete: boolean
}

// A dashboard presents both side by side but never computes one from the other.
export interface PlanMetrics {
  projected: ProjectedMetrics | null
  measured: MeasuredMetrics | null
}
