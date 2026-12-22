// Server-only application service layer. Bridges the Amplify Data API and the
// deterministic engine, under the signed-in user's RLS scope. No module here
// trusts a client-supplied owner id or authoritative state: identity comes from
// the request session (see context.ts), and stored state is read from the
// owner's RLS-scoped rows only.

export { getAppContext } from './context.ts'
export type { AppContext, UserDbClient } from './context.ts'

export type { Result, ServiceError, ServiceErrorCode } from './errors.ts'

export { getProfile, upsertProfile } from './profile.ts'

export {
  listInventory,
  getInventoryItem,
  createInventoryItem,
  updateInventoryMetadata,
} from './inventory.ts'
export type { InventoryMetadataUpdate } from './inventory.ts'

export { recordConsumption } from './consumption.ts'
export type { RecordConsumptionInput, ConsumptionResult, ConsumptionEventType } from './consumption.ts'

export { recordGrocerySpend, actualSpendForWindow } from './spend.ts'
export type { RecordSpendInput, RecordSpendResult } from './spend.ts'

export {
  generatePlanProposal,
  confirmPlan,
  getAuthoritativeState,
  persistAuthoritativeState,
} from './planning.ts'
export type {
  PlanProposal,
  ProposalBasis,
  GenerateOptions,
  ConfirmInput,
  ConfirmEntry,
  ConfirmResult,
} from './planning.ts'

export { budgetWindow, isWithinWindow, windowAnchorFor } from './period.ts'
export type { BudgetWindow } from './period.ts'

export type { ProjectedMetrics, MeasuredMetrics, PlanMetrics } from './metrics.ts'

export * as mapping from './mapping.ts'
export * as validation from './validation.ts'
