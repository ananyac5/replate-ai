import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  isCanonicalUnit,
  isBudgetPeriod,
  isStorage,
  isValidDate,
  isDecimal,
  isInteger,
  normalizeDietaryConstraints,
  validateProfileUpdate,
  validateInventoryItem,
} from './validation.ts'
import { budgetWindow, isWithinWindow, windowAnchorFor } from './period.ts'
import {
  toOptimizerProfile,
  toCandidateRecipe,
  toCandidateRecipes,
  toConfirmedBatches,
  type RecipeRow,
  type InventoryRow,
} from './mapping.ts'
import { buildValidatedPriceBook, emptyPriceBook } from './pricebook.ts'
import { assertServer } from './server-guard.ts'
import { currentPeriodAnchor, PERIOD_ORIGIN } from './anchor.ts'
import { STARTER_RECIPES, STARTER_PRICES } from './starter-recipes.ts'
import { isCanonicalUnit as isUnit } from '../engine/allocation/index.ts'

// -------------------- validation --------------------

test('canonical unit / period / storage guards', () => {
  assert.equal(isCanonicalUnit('g'), true)
  assert.equal(isCanonicalUnit('gram'), false)
  assert.equal(isBudgetPeriod('weekly'), true)
  assert.equal(isBudgetPeriod('daily'), false)
  assert.equal(isStorage('freezer'), true)
  assert.equal(isStorage('fridge'), false)
})

test('isValidDate rejects impossible calendar dates', () => {
  assert.equal(isValidDate('2027-01-05'), true)
  assert.equal(isValidDate('2027-02-31'), false)
  assert.equal(isValidDate('2027-13-01'), false)
  assert.equal(isValidDate('not-a-date'), false)
})

test('isDecimal enforces scale and range', () => {
  assert.equal(isDecimal(1.25, 2), true)
  assert.equal(isDecimal(1.255, 2), false)
  assert.equal(isDecimal(-1, 2, { min: 0 }), false)
  assert.equal(isDecimal(Number.NaN, 2), false)
  assert.equal(isDecimal(Infinity, 2), false)
})

test('isInteger enforces whole numbers and range', () => {
  assert.equal(isInteger(2, { min: 1 }), true)
  assert.equal(isInteger(0, { min: 1 }), false)
  assert.equal(isInteger(1.5), false)
})

test('normalizeDietaryConstraints trims, lowercases, dedupes; rejects bad input', () => {
  assert.deepEqual(normalizeDietaryConstraints(['Vegan', ' vegan ', 'dairy-free']), ['vegan', 'dairy-free'])
  assert.deepEqual(normalizeDietaryConstraints([]), [])
  assert.equal(normalizeDietaryConstraints('vegan'), null)
  assert.equal(normalizeDietaryConstraints(['', 'x']), null)
  assert.equal(normalizeDietaryConstraints([1 as unknown as string]), null)
})

test('validateProfileUpdate collects field errors', () => {
  const good = validateProfileUpdate({ budgetAmount: 50, budgetPeriod: 'weekly', householdSize: 2, dietaryConstraints: ['vegan'] })
  assert.deepEqual(good.errors, {})
  assert.deepEqual(good.dietary, ['vegan'])

  const bad = validateProfileUpdate({ budgetAmount: -1, budgetPeriod: 'daily', householdSize: 0, dietaryConstraints: 'x' })
  assert.ok(bad.errors.budgetAmount)
  assert.ok(bad.errors.budgetPeriod)
  assert.ok(bad.errors.householdSize)
  assert.ok(bad.errors.dietaryConstraints)
})

test('validateInventoryItem: canonical unit, quantity scale, date sanity', () => {
  assert.deepEqual(validateInventoryItem({ name: 'apples', quantity: 5, unit: 'piece' }), {})
  // zero quantity is allowed
  assert.deepEqual(validateInventoryItem({ name: 'x', quantity: 0, unit: 'g' }), {})
  const bad = validateInventoryItem({ name: '', quantity: 1.2345, unit: 'gram', purchasedAt: '2027-01-10', expiresOn: '2027-01-01' })
  assert.ok(bad.name)
  assert.ok(bad.quantity)
  assert.ok(bad.unit)
  assert.ok(bad.expiresOn) // expiry precedes purchase
})

// -------------------- period math --------------------

test('budgetWindow: weekly window is 7 days from the fixed anchor', () => {
  const w = budgetWindow('2027-01-04', 'weekly')
  assert.equal(w.lengthDays, 7)
  assert.equal(w.anchor, '2027-01-04')
  assert.equal(w.endInclusive, '2027-01-10')
  assert.equal(w.endExclusive, '2027-01-11')
})

test('budgetWindow: monthly window is 28 days', () => {
  const w = budgetWindow('2027-01-01', 'monthly')
  assert.equal(w.lengthDays, 28)
  assert.equal(w.endExclusive, '2027-01-29')
})

test('budgetWindow throws on a malformed persisted anchor', () => {
  assert.throws(() => budgetWindow('2027-02-31', 'weekly'))
})

test('isWithinWindow respects inclusive start and exclusive end', () => {
  const w = budgetWindow('2027-01-04', 'weekly')
  assert.equal(isWithinWindow('2027-01-04', w), true) // inclusive start
  assert.equal(isWithinWindow('2027-01-10', w), true) // inclusive last day
  assert.equal(isWithinWindow('2027-01-11', w), false) // exclusive end
  assert.equal(isWithinWindow('2027-01-03', w), false)
})

test('windowAnchorFor fixes windows on whole-period boundaries, not on now()', () => {
  // origin 2027-01-04 weekly: reference inside week 0 -> same anchor
  assert.equal(windowAnchorFor('2027-01-09', '2027-01-04', 'weekly'), '2027-01-04')
  // reference one day into week 1 -> next anchor, still exactly 7 days later
  assert.equal(windowAnchorFor('2027-01-11', '2027-01-04', 'weekly'), '2027-01-11')
  // reference before origin -> previous window
  assert.equal(windowAnchorFor('2027-01-02', '2027-01-04', 'weekly'), '2026-12-28')
})

// -------------------- mapping --------------------

test('toOptimizerProfile maps columns to engine profile', () => {
  const p = toOptimizerProfile({ budget_amount: 60, budget_period: 'monthly', household_size: 3, dietary_constraints: ['vegan'] })
  assert.deepEqual(p, { budgetAmount: 60, budgetPeriod: 'monthly', householdSize: 3, dietaryConstraints: ['vegan'] })
})

test('toCandidateRecipe parses ingredient quantities and conflict/compat tags', () => {
  const row: RecipeRow = {
    id: 7,
    title: 'Soup',
    ingredients: [{ name: 'carrot', quantity: '100', unit: 'g' }],
    cost_per_serving: 2.5,
    prep_minutes: 10,
    tags: ['conflicts:dairy-free', 'compatible:vegan', 'quick'],
    deleted_at: null,
  }
  const c = toCandidateRecipe(row)
  assert.equal(c.recipeId, 7)
  assert.equal(c.ingredients[0].quantity, 100)
  assert.deepEqual(c.conflictsWith, ['dairy-free'])
  assert.deepEqual(c.compatibleWith, ['vegan'])
  assert.equal(c.costPerServingDollars, 2.5)
})

test('toCandidateRecipes filters soft-deleted rows', () => {
  const rows: RecipeRow[] = [
    { id: 1, title: 'A', ingredients: [], cost_per_serving: 1, prep_minutes: 5, tags: [], deleted_at: null },
    { id: 2, title: 'B', ingredients: [], cost_per_serving: 1, prep_minutes: 5, tags: [], deleted_at: '2027-01-01T00:00:00Z' },
  ]
  assert.deepEqual(toCandidateRecipes(rows).map((r) => r.recipeId), [1])
})

test('toConfirmedBatches excludes items without a confirmed expiry and keeps quantities net', () => {
  const ref = '2027-01-05'
  const rows: InventoryRow[] = [
    { id: 1, name: 'carrot', quantity: 3, unit: 'piece', cost: 1, purchased_at: '2027-01-01', expires_on: '2027-01-20', storage: 'refrigerator', perishability_hint: 2 },
    { id: 2, name: 'salt', quantity: 100, unit: 'g', cost: 1, purchased_at: '2027-01-01', expires_on: null, storage: 'pantry', perishability_hint: 0 },
  ]
  const { batches, excludedItemIds } = toConfirmedBatches(rows, ref)
  const ids = batches.map((b) => b.itemId)
  assert.ok(ids.includes(1), 'dated eligible item included')
  assert.ok(excludedItemIds.includes(2), 'undated item excluded from optimizer batches')
  const carrot = batches.find((b) => b.itemId === 1)!
  assert.equal(carrot.quantity, 3) // quantity straight from the row, not doubled
  assert.equal(carrot.expiresOn, '2027-01-20')
})

// -------------------- price book (requirement 2) --------------------

test('buildValidatedPriceBook accepts valid entries and resolves ingredient keys', () => {
  const { priceBook, rejected } = buildValidatedPriceBook([
    { ingredient: 'Carrots', unit: 'g', pricePerUnitDollars: 0.004 },
  ])
  assert.equal(rejected.length, 0)
  assert.equal(priceBook.entries.length, 1)
  // "Carrots" resolves to the same key the allocator uses ("carrot").
  assert.equal(priceBook.entries[0].ingredientKey, 'carrot')
  assert.equal(priceBook.entries[0].unit, 'g')
})

test('buildValidatedPriceBook rejects non-canonical unit, bad price, empty name', () => {
  const { priceBook, rejected } = buildValidatedPriceBook([
    { ingredient: 'onion', unit: 'gram', pricePerUnitDollars: 1 },
    { ingredient: '', unit: 'g', pricePerUnitDollars: 1 },
    { ingredient: 'salt', unit: 'g', pricePerUnitDollars: -1 },
    { ingredient: 'sugar', unit: 'g', pricePerUnitDollars: 1.1234567 },
  ])
  assert.equal(priceBook.entries.length, 0)
  assert.equal(rejected.length, 4)
})

test('buildValidatedPriceBook keeps the first of a duplicate (ingredientKey, unit)', () => {
  const { priceBook, rejected } = buildValidatedPriceBook([
    { ingredient: 'carrot', unit: 'g', pricePerUnitDollars: 0.004 },
    { ingredient: 'Carrots', unit: 'g', pricePerUnitDollars: 0.009 },
  ])
  assert.equal(priceBook.entries.length, 1)
  assert.equal(priceBook.entries[0].pricePerUnitDollars, 0.004)
  assert.equal(rejected.length, 1)
})

test('emptyPriceBook has no entries (so unknown purchases stay confirmation-required)', () => {
  assert.deepEqual(emptyPriceBook(), { entries: [] })
})

// -------------------- server guard (requirement 4) --------------------

test('assertServer is a no-op under Node (no browser window+document)', () => {
  assert.doesNotThrow(() => assertServer())
})

test('assertServer throws when a browser window and document are present', () => {
  const g = globalThis as { window?: unknown; document?: unknown }
  const hadWindow = 'window' in g
  const hadDocument = 'document' in g
  g.window = {}
  g.document = {}
  try {
    assert.throws(() => assertServer(), /server-only|client\/browser/)
  } finally {
    if (!hadWindow) delete g.window
    if (!hadDocument) delete g.document
  }
})

// -------------------- period anchor (dashboard/settings) --------------------

test('currentPeriodAnchor is deterministic and aligns weekly windows to the origin Monday', () => {
  // PERIOD_ORIGIN (2024-01-01) is a Monday. A weekly anchor is always a Monday.
  const a = currentPeriodAnchor('weekly', '2027-01-06') // a Wednesday
  assert.equal(a, '2027-01-04') // the Monday of that week
  // Idempotent: a reference already on an anchor returns itself.
  assert.equal(currentPeriodAnchor('weekly', a), a)
  // Same reference always yields the same anchor (no now()).
  assert.equal(currentPeriodAnchor('weekly', '2027-01-06'), '2027-01-04')
})

test('currentPeriodAnchor tiles monthly (28-day) windows forward from the origin', () => {
  // Monthly windows are 28 days; anchors are origin + k*28 days.
  const a1 = currentPeriodAnchor('monthly', PERIOD_ORIGIN)
  assert.equal(a1, PERIOD_ORIGIN)
  const a2 = currentPeriodAnchor('monthly', '2024-01-28') // still window 0 (origin..+27)
  assert.equal(a2, PERIOD_ORIGIN)
  const a3 = currentPeriodAnchor('monthly', '2024-01-29') // first day of window 1
  assert.equal(a3, '2024-01-29')
})

// -------------------- starter catalog (Phase 4.6) --------------------

test('starter catalog is a curated 12–16 recipe set', () => {
  assert.ok(STARTER_RECIPES.length >= 12 && STARTER_RECIPES.length <= 16, `got ${STARTER_RECIPES.length}`)
})

test('every starter recipe has valid structure, canonical units, positive quantities', () => {
  const slugs = new Set<string>()
  for (const r of STARTER_RECIPES) {
    assert.ok(r.slug && !slugs.has(r.slug), `duplicate or missing slug: ${r.slug}`)
    slugs.add(r.slug)
    assert.ok(r.title.length > 0, `title for ${r.slug}`)
    assert.ok(r.servings >= 1, `servings for ${r.slug}`)
    assert.ok(r.prepMinutes >= 0, `prep for ${r.slug}`)
    assert.ok(r.instructions.length > 20, `instructions for ${r.slug}`)
    assert.equal(Number(r.costPerServing.toFixed(2)), r.costPerServing, `cost scale for ${r.slug}`)
    assert.ok(r.costPerServing >= 0, `cost for ${r.slug}`)
    assert.ok(r.ingredients.length > 0, `ingredients for ${r.slug}`)
    for (const ing of r.ingredients) {
      assert.ok(ing.name.trim().length > 0, `ingredient name in ${r.slug}`)
      assert.ok(typeof ing.quantity === 'number' && ing.quantity > 0, `ingredient qty in ${r.slug}`)
      assert.ok(isUnit(ing.unit), `canonical unit ${ing.unit} in ${r.slug}`)
    }
  }
})

test('starter catalog covers vegetarian and vegan options with dietary tags', () => {
  const hasVegetarian = STARTER_RECIPES.some((r) => r.tags.includes('compatible:vegetarian'))
  const hasVegan = STARTER_RECIPES.some((r) => r.tags.includes('compatible:vegan'))
  assert.ok(hasVegetarian, 'at least one vegetarian')
  assert.ok(hasVegan, 'at least one vegan')
  // A vegan recipe must also be tagged vegetarian-compatible (superset).
  for (const r of STARTER_RECIPES) {
    if (r.tags.includes('compatible:vegan')) {
      assert.ok(r.tags.includes('compatible:vegetarian'), `${r.slug}: vegan implies vegetarian`)
    }
  }
})

test('starter prices are valid and build a non-empty validated price book', () => {
  for (const p of STARTER_PRICES) {
    assert.ok(p.ingredient.trim().length > 0)
    assert.ok(isUnit(p.unit), `canonical unit ${p.unit}`)
    assert.ok(p.pricePerUnitDollars >= 0 && Number.isFinite(p.pricePerUnitDollars))
    assert.ok(/^\d+(\.\d{1,6})?$/.test(String(p.pricePerUnitDollars)), `price scale ${p.pricePerUnitDollars}`)
  }
  // No duplicate (ingredient, unit) pairs.
  const keys = new Set<string>()
  for (const p of STARTER_PRICES) {
    const k = `${p.ingredient}|${p.unit}`
    assert.ok(!keys.has(k), `duplicate price ${k}`)
    keys.add(k)
  }
})
