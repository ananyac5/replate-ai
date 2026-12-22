// Validated, explicitly identified price-book construction. Pure (no SDK, no
// server-only), so it is unit-testable in isolation.
//
// The engine prices every purchase ONLY from OptimizerInput.priceBook (via
// priceShortage), and returns null — confirmation-required, never zero — when no
// compatible price exists for a required purchase. This module is the only
// sanctioned way to build that price book in the app layer. It never derives a
// price from a recipe's cost_per_serving: a serving cost is not an ingredient
// purchase price, and using it as one would let the optimizer treat an unknown
// purchase as "free enough", silently defeating the engine's confirmation-
// required guarantee. Callers that have no real price simply omit the entry,
// and the engine flags that fill for confirmation.

import { isCanonicalUnit, resolveIngredientKey } from '../engine/allocation/index.ts'
import type { PriceBook, PriceBookEntry } from '../engine/optimizer/index.ts'
import type { Unit } from '../engine/allocation/units.ts'

// One explicitly identified price input: a human/UI-supplied ingredient name,
// the canonical unit the price is quoted in, and a per-unit dollar price. The
// ingredient name is resolved to the same canonical key the allocator uses, so
// a price entry matches the shortage it is meant to cover.
export interface PriceInput {
  ingredient: string
  unit: string
  pricePerUnitDollars: number
}

export interface PriceBookBuildResult {
  priceBook: PriceBook
  // Inputs rejected by validation, with the reason. A rejected entry is NOT
  // silently coerced or dropped into a zero price: it simply does not enter the
  // book, so the engine keeps confirmation-required behaviour for it.
  rejected: Array<{ input: PriceInput; reason: string }>
}

// Price scale matches what the engine's dollarsPerUnitToRational accepts: a
// non-negative number with at most six decimal places.
function isValidPrice(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false
  return /^\d+(\.\d{1,6})?$/.test(String(value))
}

// Build a validated price book from explicitly identified inputs. Each input
// must carry a non-empty ingredient name, a canonical unit, and a valid price.
// Duplicate (ingredientKey, unit) pairs keep the FIRST valid entry and reject
// later ones, so the book is unambiguous.
export function buildValidatedPriceBook(inputs: PriceInput[]): PriceBookBuildResult {
  const entries: PriceBookEntry[] = []
  const rejected: PriceBookBuildResult['rejected'] = []
  const seen = new Set<string>()

  for (const input of inputs) {
    if (typeof input.ingredient !== 'string' || input.ingredient.trim().length === 0) {
      rejected.push({ input, reason: 'ingredient name is required' })
      continue
    }
    if (!isCanonicalUnit(input.unit)) {
      rejected.push({ input, reason: 'unit must be a canonical unit' })
      continue
    }
    if (!isValidPrice(input.pricePerUnitDollars)) {
      rejected.push({ input, reason: 'price must be a non-negative number with at most six decimals' })
      continue
    }
    const ingredientKey = resolveIngredientKey(input.ingredient)
    const dedupeKey = `${ingredientKey}|${input.unit}`
    if (seen.has(dedupeKey)) {
      rejected.push({ input, reason: 'duplicate ingredient/unit; first entry kept' })
      continue
    }
    seen.add(dedupeKey)
    entries.push({
      ingredientKey,
      unit: input.unit as Unit,
      pricePerUnitDollars: input.pricePerUnitDollars,
    })
  }

  return { priceBook: { entries }, rejected }
}

export function emptyPriceBook(): PriceBook {
  return { entries: [] }
}
