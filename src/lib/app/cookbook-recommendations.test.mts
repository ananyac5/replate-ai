import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildCookbookRecommendations } from './cookbook-recommendations.ts'
import { STARTER_RECIPES } from './starter-recipes.ts'
import type { StarterRecipe } from './starter-recipes.ts'
import type { InventoryRow } from './mapping.ts'

const TODAY = '2026-12-23'

const recipe: StarterRecipe = {
  slug: 'test-rice',
  title: 'Test Rice Bowl',
  servings: 2,
  prepMinutes: 20,
  costPerServing: 1.5,
  tags: ['compatible:vegetarian', 'compatible:vegan'],
  ingredients: [
    { name: 'rice', quantity: 200, unit: 'g' },
    { name: 'spinach', quantity: 100, unit: 'g' },
  ],
  instructions: 'Cook rice and spinach.',
}

function item(
  id: number,
  name: string,
  quantity: number,
  unit = 'g',
  expiresOn: string | null = '2027-01-15',
): InventoryRow {
  return {
    id,
    name,
    quantity,
    unit,
    cost: 1,
    purchased_at: '2026-12-20',
    expires_on: expiresOn,
    storage: 'refrigerator',
    perishability_hint: 2,
  }
}

const fullInventory = [
  item(1, 'rice', 200),
  item(2, 'spinach', 100),
]

test('complete inventory supports Cook Now', () => {
  const [result] = buildCookbookRecommendations(
    [recipe], fullInventory, ['vegetarian'], TODAY,
  )

  assert.equal(result.canCook, true)
  assert.equal(result.matchedIngredients, 2)
  assert.equal(result.totalIngredients, 2)
  assert.deepEqual(result.missing, [])
})

test('partial quantity produces accurate shortage', () => {
  const [result] = buildCookbookRecommendations(
    [recipe],
    [item(1, 'rice', 100), item(2, 'spinach', 100)],
    ['vegetarian'],
    TODAY,
  )

  assert.equal(result.canCook, false)
  assert.equal(result.matchedIngredients, 1)
  assert.equal(result.missing.length, 1)
  assert.equal(result.missing[0].quantity, 100)
  assert.equal(result.missing[0].unit, 'g')
})

test('empty inventory does not imply availability', () => {
  const [result] = buildCookbookRecommendations(
    [recipe], [], ['vegetarian'], TODAY,
  )

  assert.equal(result.canCook, false)
  assert.equal(result.matchedIngredients, 0)
  assert.equal(result.missing.length, 2)
})

test('dietary conflict prevents Cook Now', () => {
  const conflictingRecipe = {
    ...recipe,
    tags: ['conflicts:vegan'],
  }

  const [result] = buildCookbookRecommendations(
    [conflictingRecipe], fullInventory, ['vegan'], TODAY,
  )

  assert.equal(result.dietary, 'conflicting')
  assert.equal(result.canCook, false)
})

test('unknown dietary compatibility is not confirmed', () => {
  const [result] = buildCookbookRecommendations(
    [{ ...recipe, tags: [] }],
    fullInventory,
    ['vegan'],
    TODAY,
  )

  assert.equal(result.dietary, 'unknown')
  assert.equal(result.canCook, false)
})

test('expired ingredients are excluded', () => {
  const [result] = buildCookbookRecommendations(
    [recipe],
    [
      item(1, 'rice', 200),
      item(2, 'spinach', 100, 'g', '2026-12-22'),
    ],
    [],
    TODAY,
  )

  assert.equal(result.canCook, false)
  assert.equal(result.matchedIngredients, 1)
  assert.deepEqual(result.useSoon, [])
})

test('unconfirmed expiration dates are excluded', () => {
  const [result] = buildCookbookRecommendations(
    [recipe],
    [
      item(1, 'rice', 200),
      item(2, 'spinach', 100, 'g', null),
    ],
    [],
    TODAY,
  )

  assert.equal(result.canCook, false)
  assert.equal(result.matchedIngredients, 1)
})

test('ingredients expiring within two days are highlighted', () => {
  const [result] = buildCookbookRecommendations(
    [recipe],
    [
      item(1, 'rice', 200),
      item(2, 'spinach', 100, 'g', '2026-12-24'),
    ],
    [],
    TODAY,
  )

  assert.equal(result.canCook, true)
  assert.deepEqual(result.useSoon, ['spinach'])
})

test('incompatible units are not converted automatically', () => {
  const [result] = buildCookbookRecommendations(
    [recipe],
    [
      item(1, 'rice', 200, 'ml'),
      item(2, 'spinach', 100),
    ],
    [],
    TODAY,
  )

  assert.equal(result.canCook, false)
  assert.equal(result.matchedIngredients, 1)
  assert.equal(result.missing[0].quantity, 200)
})

test('unavailable inventory remains unknown', () => {
  const [result] = buildCookbookRecommendations(
    [recipe], null, [], TODAY,
  )

  assert.equal(result.matchedIngredients, null)
  assert.equal(result.canCook, false)
  assert.deepEqual(result.missing, [])
})

test('unavailable profile prevents confirmed recommendation', () => {
  const [result] = buildCookbookRecommendations(
    [recipe], fullInventory, null, TODAY,
  )

  assert.equal(result.dietary, null)
  assert.equal(result.canCook, false)
})

test('recipe evaluations are independent and read-only', () => {
  const before = JSON.stringify(fullInventory)

  const results = buildCookbookRecommendations(
    [recipe, { ...recipe, slug: 'second-recipe' }],
    fullInventory,
    [],
    TODAY,
  )

  assert.equal(results.length, 2)
  assert.equal(results[0].canCook, true)
  assert.equal(results[1].canCook, true)
  assert.equal(JSON.stringify(fullInventory), before)
})

test('starter catalog produces valid allocation results', () => {
  const results = buildCookbookRecommendations(
    STARTER_RECIPES, [], [], TODAY,
  )

  assert.equal(results.length, STARTER_RECIPES.length)

  for (const result of results) {
    assert.equal(
      result.matchedIngredients,
      0,
      `Invalid ingredient requirements in ${result.slug}`,
    )
    assert.equal(result.canCook, false)
    assert.equal(result.missing.length, result.totalIngredients)
  }
})