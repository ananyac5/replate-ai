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
  removeInventoryItem,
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
  replanActivePlan,
  acceptReplan,
  completeMeal,
  getCompletedDates,
} from './planning.ts'
// persistAuthoritativeState is intentionally NOT exported: the only sanctioned
// way to persist authoritative state is acceptReplan, which recomputes it
// server-side. Direct persistence of a client-supplied state is not a public
// service.
export type {
  PlanProposal,
  ProposalBasis,
  GenerateOptions,
  ConfirmInput,
  ConfirmEntry,
  ConfirmResult,
  ReplanOptions,
  ReplanProposal,
  AcceptReplanResult,
  RecipeDetail,
  ShoppingListLine,
  BudgetBreakdown,
  CompleteMealInput,
  CompleteMealResult,
} from './planning.ts'

export { buildValidatedPriceBook, emptyPriceBook } from './pricebook.ts'
export type { PriceInput, PriceBookBuildResult } from './pricebook.ts'

export { ensureStarterRecipes, starterPriceBook } from './catalog.ts'
export type { EnsureStarterResult } from './catalog.ts'
export { STARTER_RECIPES, STARTER_PRICES } from './starter-recipes.ts'
export type { StarterRecipe, StarterIngredient, StarterPrice } from './starter-recipes.ts'

export { budgetWindow, isWithinWindow, windowAnchorFor } from './period.ts'
export type { BudgetWindow } from './period.ts'

export { currentPeriodAnchor, todayUtc, PERIOD_ORIGIN } from './anchor.ts'

export type { ProjectedMetrics, MeasuredMetrics, PlanMetrics } from './metrics.ts'

export * as mapping from './mapping.ts'
export * as validation from './validation.ts'
