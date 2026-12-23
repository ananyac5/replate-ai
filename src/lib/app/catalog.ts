import { assertServer } from './server-guard.ts'
import type { AppContext } from './context.ts'
import { err, fromBackendError, ok, type Result } from './errors.ts'
import { STARTER_RECIPES, STARTER_PRICES } from './starter-recipes.ts'
import { buildValidatedPriceBook } from './pricebook.ts'
import type { PriceBook } from '../engine/optimizer/index.ts'

assertServer()

// Starter catalog initialization + the estimated starter price book.
//
// ensureStarterRecipes copies the curated catalog into the signed-in user's own
// rows (source='seed') via the concurrency-safe ensure_starter_recipes RPC. The
// RPC takes a per-owner advisory lock, seeds only when the user has zero seed
// recipes, validates every recipe, and never touches user-created recipes — so
// repeat and concurrent calls are safe no-ops.

export interface EnsureStarterResult {
  inserted: number
  alreadySeeded: boolean
}

export async function ensureStarterRecipes(ctx: AppContext): Promise<Result<EnsureStarterResult>> {
  // Shape the catalog into the RPC payload. Ingredient quantities are sent as
  // strings so the server-side recipe_ingredients_valid regex (which matches a
  // decimal string) accepts them, matching how user recipes are stored.
  const payload = STARTER_RECIPES.map((r) => ({
    title: r.title,
    cost_per_serving: r.costPerServing,
    prep_minutes: r.prepMinutes,
    tags: r.tags,
    ingredients: r.ingredients.map((i) => ({
      name: i.name,
      quantity: String(i.quantity),
      unit: i.unit,
    })),
  }))

  const { data, error } = await ctx.db.rpc('ensure_starter_recipes', { p_recipes: payload })
  if (error) return { ok: false, error: fromBackendError(error, 'could not initialize starter recipes') }
  const rows = Array.isArray(data) ? data : data ? [data] : []
  const r = rows[0] as { out_inserted: number; out_already_seeded: boolean } | undefined
  if (!r) return err('backend', 'starter initialization returned no result')
  return ok({ inserted: r.out_inserted, alreadySeeded: r.out_already_seeded })
}

// The estimated starter price book, validated through buildValidatedPriceBook.
// Ingredients with no entry stay confirmation-required in the engine (never
// treated as free). Estimates only — not live market prices.
export function starterPriceBook(): PriceBook {
  return buildValidatedPriceBook(
    STARTER_PRICES.map((p) => ({
      ingredient: p.ingredient,
      unit: p.unit,
      pricePerUnitDollars: p.pricePerUnitDollars,
    })),
  ).priceBook
}
