import type { StarterRecipe } from './starter-recipes.ts'
import type { InventoryRow } from './mapping.ts'
import { toConfirmedBatches } from './mapping.ts'
import { allocateIngredients } from '../engine/allocation/index.ts'
import {
  dietaryCompatibility,
  freshForSlot,
  type DietaryCompatibility,
} from '../engine/optimizer/index.ts'

export interface CookbookRecommendation {
  slug: string
  dietary: DietaryCompatibility | null
  matchedIngredients: number | null
  totalIngredients: number
  canCook: boolean
  missing: Array<{
    name: string
    quantity: number
    unit: string
  }>
  useSoon: string[]
}

export function buildCookbookRecommendations(
  recipes: StarterRecipe[],
  inventory: InventoryRow[] | null,
  dietaryConstraints: string[] | null,
  today: string,
): CookbookRecommendation[] {
  const batches = inventory
    ? toConfirmedBatches(inventory, today).batches.filter(
        (batch) => freshForSlot(batch.expiresOn, today),
      )
    : []

  return recipes.map((recipe) => {
    const compatible = recipe.tags
      .filter((tag) => tag.startsWith('compatible:'))
      .map((tag) => tag.slice('compatible:'.length))

    const conflicts = recipe.tags
      .filter((tag) => tag.startsWith('conflicts:'))
      .map((tag) => tag.slice('conflicts:'.length))

    const dietary =
      dietaryConstraints === null
        ? null
        : dietaryCompatibility(
            dietaryConstraints,
            conflicts,
            compatible,
          )

    const result: CookbookRecommendation = {
      slug: recipe.slug,
      dietary,
      matchedIngredients: null,
      totalIngredients: recipe.ingredients.length,
      canCook: false,
      missing: [],
      useSoon: [],
    }

    if (inventory === null) return result

    const allocation = allocateIngredients(
      [
        {
          recipeId: recipe.slug,
          title: recipe.title,
          ingredients: recipe.ingredients,
        },
      ],
      [
        {
          slotId: recipe.slug,
          recipeId: recipe.slug,
          date: today,
          servings: 1,
        },
      ],
      batches,
    )

    const slot = allocation.perSlot[0]

    if (
      !slot?.valid ||
      allocation.shortfalls.some(
        (item) =>
          item.reason === 'invalidRequirement' ||
          item.reason === 'invalidInput',
      )
    ) {
      return result
    }

    const batchById = new Map(
      batches.map((batch) => [batch.itemId, batch]),
    )

    const useSoon = new Set<string>()

    for (const line of allocation.lines) {
      const batch = batchById.get(line.batchItemId)
      const daysLeft = batch?.urgency.daysLeft

      if (
        batch &&
        typeof daysLeft === 'number' &&
        daysLeft >= 0 &&
        daysLeft <= 2
      ) {
        useSoon.add(batch.ingredientName)
      }
    }

    return {
      ...result,
      matchedIngredients: slot.requirements.filter(
        (item) => item.fullySatisfied,
      ).length,
      canCook: slot.fullySatisfied && dietary === 'compatible',
      missing: allocation.shortfalls.map((item) => ({
        name: item.displayName,
        quantity: item.missingQuantity,
        unit: item.requirementUnit,
      })),
      useSoon: [...useSoon],
    }
  })
}