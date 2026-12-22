import type { AppContext } from './context.ts'
import { assertServer } from './server-guard.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import { validateInventoryItem, type InventoryItemInput } from './validation.ts'
import type { InventoryRow } from './mapping.ts'

assertServer()

const INVENTORY_COLUMNS =
  'id, name, quantity, unit, cost, purchased_at, expires_on, storage, perishability_hint'

// Service 2: owner-scoped inventory CRUD with canonical unit and quantity
// validation. Quantity and unit are NOT updatable here on an existing row: the
// remediation migration revoked those column grants, so quantity moves only
// through record_consumption (service 8). Create and metadata-update are the
// only mutations this service performs; owner scoping is by RLS.

export async function listInventory(ctx: AppContext): Promise<Result<InventoryRow[]>> {
  const { data, error } = await ctx.db
    .from('inventory_items')
    .select(INVENTORY_COLUMNS)
    .order('expires_on', { ascending: true, nullsFirst: false })
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })
  return ok((data ?? []) as InventoryRow[])
}

export async function getInventoryItem(
  ctx: AppContext,
  id: number,
): Promise<Result<InventoryRow | null>> {
  const { data, error } = await ctx.db
    .from('inventory_items')
    .select(INVENTORY_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })
  return ok((data as InventoryRow) ?? null)
}

export async function createInventoryItem(
  ctx: AppContext,
  input: InventoryItemInput,
): Promise<Result<InventoryRow>> {
  const errors = validateInventoryItem(input)
  if (Object.keys(errors).length > 0) {
    return err('validation', 'inventory item failed validation', { fields: errors })
  }
  const row = {
    name: input.name.trim(),
    quantity: input.quantity,
    unit: input.unit,
    cost: input.cost ?? 0,
    purchased_at: input.purchasedAt ?? null,
    expires_on: input.expiresOn ?? null,
    storage: input.storage ?? 'pantry',
    perishability_hint: input.perishabilityHint ?? 1,
  }
  const { data, error } = await ctx.db
    .from('inventory_items')
    .insert(row)
    .select(INVENTORY_COLUMNS)
    .single()
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })
  return ok(data as InventoryRow)
}

// Metadata-only update: name, cost, dates, storage, perishability. Quantity and
// unit are intentionally excluded (see record_consumption write path). An
// attempt to pass them is rejected before the write so the caller gets a clear
// message rather than a silent no-op or a 42501 on the revoked columns.
export interface InventoryMetadataUpdate {
  name?: string
  cost?: number
  purchasedAt?: string | null
  expiresOn?: string | null
  storage?: string
  perishabilityHint?: number
}

export async function updateInventoryMetadata(
  ctx: AppContext,
  id: number,
  input: InventoryMetadataUpdate & { quantity?: never; unit?: never },
): Promise<Result<InventoryRow>> {
  if ('quantity' in input || 'unit' in input) {
    return err('validation', 'quantity and unit change only through consumption recording', {
      fields: { quantity: 'immutable here', unit: 'immutable here' },
    })
  }
  // Reuse the item validator over the fields present.
  const probe = validateInventoryItem({
    name: input.name ?? 'x',
    quantity: 0,
    unit: 'g',
    cost: input.cost,
    purchasedAt: input.purchasedAt,
    expiresOn: input.expiresOn,
    storage: input.storage,
    perishabilityHint: input.perishabilityHint,
  })
  // Drop the dummy quantity/unit/name entries we did not actually validate.
  delete probe.quantity
  delete probe.unit
  if (input.name === undefined) delete probe.name
  if (Object.keys(probe).length > 0) {
    return err('validation', 'inventory update failed validation', { fields: probe })
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (input.name !== undefined) patch.name = input.name.trim()
  if (input.cost !== undefined) patch.cost = input.cost
  if (input.purchasedAt !== undefined) patch.purchased_at = input.purchasedAt
  if (input.expiresOn !== undefined) patch.expires_on = input.expiresOn
  if (input.storage !== undefined) patch.storage = input.storage
  if (input.perishabilityHint !== undefined) patch.perishability_hint = input.perishabilityHint

  const { data, error } = await ctx.db
    .from('inventory_items')
    .update(patch)
    .eq('id', id)
    .select(INVENTORY_COLUMNS)
    .maybeSingle()
  if (error) return err('backend', fromBackendError(error).message, { cause: error.code })
  if (!data) return err('not_found', `inventory item ${id} not found`)
  return ok(data as InventoryRow)
}

// Removes an inventory item the caller owns. RLS scopes the delete to the owner.
// An item that has recorded consumption history cannot be deleted: the
// consumption_events composite foreign key is ON DELETE RESTRICT, so the backend
// refuses it (surfaced as a conflict). That is intentional — history is
// preserved; the caller should record what happened to the item (used / expired
// / discarded) through recordConsumption rather than erasing it.
export async function removeInventoryItem(ctx: AppContext, id: number): Promise<Result<void>> {
  if (!Number.isInteger(id) || id <= 0) return err('validation', 'id must be a positive integer')
  const { data, error } = await ctx.db
    .from('inventory_items')
    .delete()
    .eq('id', id)
    .select('id')
  if (error) {
    const mapped = fromBackendError(error, 'could not remove the item')
    if (mapped.code === 'conflict') {
      return err('conflict', 'this item has recorded consumption history and cannot be deleted; record what happened to it instead', { cause: mapped.cause })
    }
    return { ok: false, error: mapped }
  }
  // An RLS-scoped delete of a non-owned/absent row affects no rows.
  if (!Array.isArray(data) || data.length === 0) {
    return err('not_found', `inventory item ${id} not found`)
  }
  return ok(undefined)
}
