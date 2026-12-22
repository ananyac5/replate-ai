import type { AppContext } from './context.ts'
import { assertServer } from './server-guard.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import { validateProfileUpdate, type ProfileUpdateInput } from './validation.ts'
import { toOptimizerProfile, type ProfileRow } from './mapping.ts'
import type { OptimizerProfile } from '../engine/optimizer/index.ts'

assertServer()

const PROFILE_COLUMNS = 'budget_amount, budget_period, household_size, dietary_constraints'

// Service 1: profile retrieval and validated preference updates.
// Owner scoping is entirely by RLS + the owner_id default; no owner id is sent.

export async function getProfile(ctx: AppContext): Promise<Result<OptimizerProfile | null>> {
  const { data, error } = await ctx.db
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .maybeSingle()
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })
  if (!data) return ok(null)
  return ok(toOptimizerProfile(data as ProfileRow))
}

export async function upsertProfile(
  ctx: AppContext,
  input: ProfileUpdateInput,
): Promise<Result<OptimizerProfile>> {
  const { errors, dietary } = validateProfileUpdate(input)
  if (Object.keys(errors).length > 0) {
    return err('validation', 'profile update failed validation', { fields: errors })
  }

  // One profile per user (unique owner index). Upsert on the owner so repeated
  // saves update in place rather than colliding. owner_id is never supplied:
  // the insert path relies on the column default auth.uid(), and the update
  // path is RLS-scoped to the caller.
  const existing = await ctx.db.from('profiles').select('id').maybeSingle()
  if (existing.error) {
    return err('backend', fromBackendError(existing.error).message, { cause: existing.error.code })
  }

  const row = {
    budget_amount: input.budgetAmount,
    budget_period: input.budgetPeriod,
    household_size: input.householdSize,
    dietary_constraints: dietary,
    updated_at: new Date().toISOString(),
  }

  const write = existing.data
    ? await ctx.db.from('profiles').update(row).eq('id', (existing.data as { id: number }).id).select(PROFILE_COLUMNS).single()
    : await ctx.db.from('profiles').insert(row).select(PROFILE_COLUMNS).single()

  if (write.error) {
    return err('backend', fromBackendError(write.error).message, { cause: write.error.code })
  }
  return ok(toOptimizerProfile(write.data as ProfileRow))
}
