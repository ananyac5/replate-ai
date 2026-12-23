// Curated starter recipe catalog + estimated ingredient prices. Pure data (no
// SDK, no server-only), so it is unit-testable in isolation.
//
// These are affordable, realistic student meals with canonical-unit ingredient
// quantities, serving sizes, and plain preparation instructions. Dietary tags
// use the convention mapping.ts understands: "conflicts:<tag>" marks a dietary
// constraint the recipe violates (e.g. a dairy dish conflicts with "dairy-free"),
// and "compatible:<tag>" marks a constraint the recipe explicitly satisfies.
//
// A recipe is seeded into a user's own rows (source='seed') on request; it is
// never written globally or as admin. Prices below are clearly ESTIMATES, fed
// through buildValidatedPriceBook; they are not live or fabricated market prices,
// and the user can edit them.

import type { CanonicalUnit } from './validation.ts'

export interface StarterIngredient {
  name: string
  quantity: number
  unit: CanonicalUnit
}

export interface StarterRecipe {
  // Stable natural key used for idempotent seeding (never shown to users).
  slug: string
  title: string
  servings: number
  prepMinutes: number
  ingredients: StarterIngredient[]
  // Tags written to recipes.tags, including conflicts:/compatible: dietary tags.
  tags: string[]
  costPerServing: number
  instructions: string
}

// Dietary tag helpers: a recipe declares every constraint it is compatible with,
// and every constraint it conflicts with, so the engine classifies it as
// compatible / conflicting / unknown conservatively (it never asserts allergy
// safety).
const VEG = ['compatible:vegetarian']
const VEGAN = ['compatible:vegetarian', 'compatible:vegan']
const HAS_DAIRY = ['conflicts:vegan', 'conflicts:dairy-free']
const HAS_MEAT = ['conflicts:vegetarian', 'conflicts:vegan', 'conflicts:pescatarian']
const HAS_FISH = ['conflicts:vegetarian', 'conflicts:vegan', 'compatible:pescatarian']
const HAS_GLUTEN = ['conflicts:gluten-free']
const HAS_NUTS = ['conflicts:nut-free']

export const STARTER_RECIPES: StarterRecipe[] = [
  {
    slug: 'veg-fried-rice',
    title: 'Vegetable Fried Rice',
    servings: 2,
    prepMinutes: 20,
    ingredients: [
      { name: 'rice', quantity: 200, unit: 'g' },
      { name: 'carrot', quantity: 1, unit: 'piece' },
      { name: 'frozen peas', quantity: 100, unit: 'g' },
      { name: 'soy sauce', quantity: 2, unit: 'tbsp' },
      { name: 'vegetable oil', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEGAN, 'quick', 'batch'],
    costPerServing: 1.4,
    instructions:
      'Cook the rice and let it cool. Dice the carrot and stir-fry with the peas in the oil for 3 minutes. Add the rice and soy sauce, toss over high heat for 4–5 minutes, and serve.',
  },
  {
    slug: 'lentil-soup',
    title: 'Red Lentil Soup',
    servings: 4,
    prepMinutes: 30,
    ingredients: [
      { name: 'red lentils', quantity: 300, unit: 'g' },
      { name: 'onion', quantity: 1, unit: 'piece' },
      { name: 'carrot', quantity: 2, unit: 'piece' },
      { name: 'vegetable stock', quantity: 1, unit: 'l' },
      { name: 'cumin', quantity: 1, unit: 'tsp' },
    ],
    tags: [...VEGAN, 'batch', 'freezer-friendly'],
    costPerServing: 0.9,
    instructions:
      'Soften the chopped onion and carrot in a pot for 5 minutes. Add the rinsed lentils, stock, and cumin. Simmer 20 minutes until the lentils break down, then blend or mash to your preferred texture.',
  },
  {
    slug: 'pasta-tomato',
    title: 'Tomato Basil Pasta',
    servings: 2,
    prepMinutes: 20,
    ingredients: [
      { name: 'pasta', quantity: 200, unit: 'g' },
      { name: 'canned tomatoes', quantity: 1, unit: 'can' },
      { name: 'garlic', quantity: 2, unit: 'piece' },
      { name: 'olive oil', quantity: 1, unit: 'tbsp' },
      { name: 'basil', quantity: 1, unit: 'bunch' },
    ],
    tags: [...VEGAN, ...HAS_GLUTEN, 'quick'],
    costPerServing: 1.1,
    instructions:
      'Boil the pasta until al dente. Meanwhile sauté sliced garlic in the oil, add the tomatoes, and simmer 10 minutes. Toss the drained pasta through the sauce and finish with torn basil.',
  },
  {
    slug: 'chickpea-curry',
    title: 'Chickpea & Spinach Curry',
    servings: 4,
    prepMinutes: 30,
    ingredients: [
      { name: 'chickpeas', quantity: 2, unit: 'can' },
      { name: 'spinach', quantity: 200, unit: 'g' },
      { name: 'onion', quantity: 1, unit: 'piece' },
      { name: 'canned tomatoes', quantity: 1, unit: 'can' },
      { name: 'curry powder', quantity: 2, unit: 'tbsp' },
      { name: 'rice', quantity: 300, unit: 'g' },
    ],
    tags: [...VEGAN, 'batch'],
    costPerServing: 1.3,
    instructions:
      'Fry the chopped onion with the curry powder for 3 minutes. Add the tomatoes and drained chickpeas, simmer 15 minutes, then stir in the spinach until wilted. Serve over cooked rice.',
  },
  {
    slug: 'omelette',
    title: 'Cheese & Herb Omelette',
    servings: 1,
    prepMinutes: 10,
    ingredients: [
      { name: 'egg', quantity: 3, unit: 'piece' },
      { name: 'cheese', quantity: 40, unit: 'g' },
      { name: 'butter', quantity: 1, unit: 'tbsp' },
      { name: 'chives', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEG, ...HAS_DAIRY, 'quick'],
    costPerServing: 1.2,
    instructions:
      'Beat the eggs with a pinch of salt. Melt the butter in a pan over medium heat, pour in the eggs, and as they set fold in the grated cheese and chives. Fold and slide onto a plate.',
  },
  {
    slug: 'tuna-pasta-salad',
    title: 'Tuna Pasta Salad',
    servings: 3,
    prepMinutes: 20,
    ingredients: [
      { name: 'pasta', quantity: 250, unit: 'g' },
      { name: 'canned tuna', quantity: 1, unit: 'can' },
      { name: 'sweetcorn', quantity: 1, unit: 'can' },
      { name: 'mayonnaise', quantity: 3, unit: 'tbsp' },
    ],
    tags: [...HAS_FISH, ...HAS_GLUTEN, 'quick', 'batch'],
    costPerServing: 1.5,
    instructions:
      'Boil and cool the pasta. Drain the tuna and sweetcorn, then fold everything together with the mayonnaise and a little salt and pepper. Chill before serving.',
  },
  {
    slug: 'bean-chili',
    title: 'Three-Bean Chili',
    servings: 4,
    prepMinutes: 35,
    ingredients: [
      { name: 'kidney beans', quantity: 1, unit: 'can' },
      { name: 'black beans', quantity: 1, unit: 'can' },
      { name: 'canned tomatoes', quantity: 1, unit: 'can' },
      { name: 'onion', quantity: 1, unit: 'piece' },
      { name: 'bell pepper', quantity: 1, unit: 'piece' },
      { name: 'chili powder', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEGAN, 'batch', 'freezer-friendly'],
    costPerServing: 1.0,
    instructions:
      'Soften the diced onion and pepper for 5 minutes. Add the chili powder, tomatoes, and drained beans. Simmer 25 minutes, stirring occasionally, until thick.',
  },
  {
    slug: 'chicken-rice-bowl',
    title: 'Chicken & Veg Rice Bowl',
    servings: 2,
    prepMinutes: 25,
    ingredients: [
      { name: 'chicken breast', quantity: 300, unit: 'g' },
      { name: 'rice', quantity: 200, unit: 'g' },
      { name: 'broccoli', quantity: 200, unit: 'g' },
      { name: 'soy sauce', quantity: 2, unit: 'tbsp' },
    ],
    tags: [...HAS_MEAT, 'batch'],
    costPerServing: 2.1,
    instructions:
      'Cook the rice. Pan-fry diced chicken until cooked through, then add the broccoli florets and a splash of water to steam for 4 minutes. Toss with soy sauce and serve over rice.',
  },
  {
    slug: 'veggie-stirfry',
    title: 'Tofu Vegetable Stir-Fry',
    servings: 2,
    prepMinutes: 20,
    ingredients: [
      { name: 'tofu', quantity: 300, unit: 'g' },
      { name: 'mixed vegetables', quantity: 300, unit: 'g' },
      { name: 'soy sauce', quantity: 2, unit: 'tbsp' },
      { name: 'vegetable oil', quantity: 1, unit: 'tbsp' },
      { name: 'rice', quantity: 200, unit: 'g' },
    ],
    tags: [...VEGAN, 'quick'],
    costPerServing: 1.7,
    instructions:
      'Press and cube the tofu, then fry in the oil until golden. Add the vegetables and stir-fry 4 minutes, finish with soy sauce, and serve over cooked rice.',
  },
  {
    slug: 'baked-potato',
    title: 'Loaded Baked Potato',
    servings: 2,
    prepMinutes: 50,
    ingredients: [
      { name: 'potato', quantity: 2, unit: 'piece' },
      { name: 'cheese', quantity: 60, unit: 'g' },
      { name: 'beans', quantity: 1, unit: 'can' },
      { name: 'butter', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEG, ...HAS_DAIRY],
    costPerServing: 1.0,
    instructions:
      'Bake the potatoes at 200°C for 45 minutes until soft. Warm the beans. Split each potato, add butter, grated cheese, and the beans, and serve.',
  },
  {
    slug: 'peanut-noodles',
    title: 'Peanut Sesame Noodles',
    servings: 2,
    prepMinutes: 15,
    ingredients: [
      { name: 'noodles', quantity: 200, unit: 'g' },
      { name: 'peanut butter', quantity: 3, unit: 'tbsp' },
      { name: 'soy sauce', quantity: 2, unit: 'tbsp' },
      { name: 'carrot', quantity: 1, unit: 'piece' },
    ],
    tags: [...VEGAN, ...HAS_GLUTEN, ...HAS_NUTS, 'quick'],
    costPerServing: 1.3,
    instructions:
      'Cook the noodles. Whisk the peanut butter and soy sauce with a splash of hot water into a sauce. Toss with the drained noodles and grated raw carrot.',
  },
  {
    slug: 'shakshuka',
    title: 'Shakshuka',
    servings: 2,
    prepMinutes: 25,
    ingredients: [
      { name: 'egg', quantity: 4, unit: 'piece' },
      { name: 'canned tomatoes', quantity: 1, unit: 'can' },
      { name: 'bell pepper', quantity: 1, unit: 'piece' },
      { name: 'onion', quantity: 1, unit: 'piece' },
      { name: 'paprika', quantity: 1, unit: 'tsp' },
    ],
    tags: [...VEG, 'quick'],
    costPerServing: 1.2,
    instructions:
      'Soften the sliced onion and pepper, add the tomatoes and paprika, and simmer 10 minutes. Make wells and crack in the eggs, cover, and cook until the whites set.',
  },
  {
    slug: 'oatmeal',
    title: 'Banana Oatmeal',
    servings: 1,
    prepMinutes: 10,
    ingredients: [
      { name: 'oats', quantity: 60, unit: 'g' },
      { name: 'milk', quantity: 250, unit: 'ml' },
      { name: 'banana', quantity: 1, unit: 'piece' },
      { name: 'honey', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEG, ...HAS_DAIRY, 'quick'],
    costPerServing: 0.6,
    instructions:
      'Simmer the oats in the milk for 5 minutes until creamy. Top with sliced banana and a drizzle of honey.',
  },
  {
    slug: 'minestrone',
    title: 'Minestrone Soup',
    servings: 4,
    prepMinutes: 35,
    ingredients: [
      { name: 'pasta', quantity: 150, unit: 'g' },
      { name: 'canned tomatoes', quantity: 1, unit: 'can' },
      { name: 'beans', quantity: 1, unit: 'can' },
      { name: 'carrot', quantity: 2, unit: 'piece' },
      { name: 'celery', quantity: 2, unit: 'piece' },
      { name: 'vegetable stock', quantity: 1, unit: 'l' },
    ],
    tags: [...VEGAN, ...HAS_GLUTEN, 'batch', 'freezer-friendly'],
    costPerServing: 0.95,
    instructions:
      'Soften the diced carrot and celery. Add the tomatoes, beans, and stock, simmer 15 minutes, then add the pasta and cook until tender.',
  },
  {
    // Rescue-oriented: uses FRESH tomato (the canonical 'tomato' key, in grams)
    // rather than canned, so a typical fridge of fresh tomatoes is actually
    // matched and used before it spoils.
    slug: 'fresh-tomato-pasta',
    title: 'Fresh Tomato Pasta',
    servings: 2,
    prepMinutes: 20,
    ingredients: [
      { name: 'pasta', quantity: 180, unit: 'g' },
      { name: 'tomato', quantity: 300, unit: 'g' },
      { name: 'garlic', quantity: 2, unit: 'piece' },
      { name: 'olive oil', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEGAN, ...HAS_GLUTEN, 'quick', 'rescue'],
    costPerServing: 1.1,
    instructions:
      'Boil the pasta. Meanwhile chop the fresh tomatoes and sauté with sliced garlic in the oil for 8–10 minutes until saucy. Toss the drained pasta through and season.',
  },
  {
    // Rescue-oriented: pairs fresh spinach (grams) with milk (millilitres), the
    // canonical forms a fridge actually holds, so both are used before expiry.
    slug: 'creamed-spinach-rice',
    title: 'Creamy Spinach Rice',
    servings: 2,
    prepMinutes: 20,
    ingredients: [
      { name: 'spinach', quantity: 150, unit: 'g' },
      { name: 'milk', quantity: 200, unit: 'ml' },
      { name: 'rice', quantity: 150, unit: 'g' },
      { name: 'garlic', quantity: 1, unit: 'piece' },
      { name: 'butter', quantity: 1, unit: 'tbsp' },
    ],
    tags: [...VEG, ...HAS_DAIRY, 'rescue'],
    costPerServing: 1.0,
    instructions:
      'Cook the rice. Wilt the spinach with the garlic in the butter, pour in the milk, and simmer 3–4 minutes into a light creamy sauce. Fold through the rice and serve.',
  },
]

// ESTIMATED per-unit ingredient prices (USD), clearly not live market prices.
// Keyed by ingredient name in the canonical unit used by the recipes. Anything
// not listed stays unpriced in the engine (confirmation-required, never free).
export interface StarterPrice {
  ingredient: string
  unit: CanonicalUnit
  pricePerUnitDollars: number
}

export const STARTER_PRICES: StarterPrice[] = [
  { ingredient: 'rice', unit: 'g', pricePerUnitDollars: 0.003 },
  { ingredient: 'pasta', unit: 'g', pricePerUnitDollars: 0.004 },
  { ingredient: 'noodles', unit: 'g', pricePerUnitDollars: 0.006 },
  { ingredient: 'oats', unit: 'g', pricePerUnitDollars: 0.004 },
  { ingredient: 'red lentils', unit: 'g', pricePerUnitDollars: 0.004 },
  { ingredient: 'carrot', unit: 'piece', pricePerUnitDollars: 0.3 },
  { ingredient: 'onion', unit: 'piece', pricePerUnitDollars: 0.3 },
  { ingredient: 'potato', unit: 'piece', pricePerUnitDollars: 0.4 },
  { ingredient: 'bell pepper', unit: 'piece', pricePerUnitDollars: 0.8 },
  { ingredient: 'celery', unit: 'piece', pricePerUnitDollars: 0.25 },
  { ingredient: 'banana', unit: 'piece', pricePerUnitDollars: 0.25 },
  { ingredient: 'garlic', unit: 'piece', pricePerUnitDollars: 0.15 },
  { ingredient: 'egg', unit: 'piece', pricePerUnitDollars: 0.3 },
  { ingredient: 'frozen peas', unit: 'g', pricePerUnitDollars: 0.004 },
  { ingredient: 'spinach', unit: 'g', pricePerUnitDollars: 0.01 },
  { ingredient: 'tomato', unit: 'g', pricePerUnitDollars: 0.004 },
  { ingredient: 'broccoli', unit: 'g', pricePerUnitDollars: 0.006 },
  { ingredient: 'mixed vegetables', unit: 'g', pricePerUnitDollars: 0.005 },
  { ingredient: 'tofu', unit: 'g', pricePerUnitDollars: 0.008 },
  { ingredient: 'chicken breast', unit: 'g', pricePerUnitDollars: 0.012 },
  { ingredient: 'cheese', unit: 'g', pricePerUnitDollars: 0.012 },
  { ingredient: 'butter', unit: 'tbsp', pricePerUnitDollars: 0.15 },
  { ingredient: 'milk', unit: 'ml', pricePerUnitDollars: 0.0012 },
  { ingredient: 'canned tomatoes', unit: 'can', pricePerUnitDollars: 1.0 },
  { ingredient: 'canned tuna', unit: 'can', pricePerUnitDollars: 1.5 },
  { ingredient: 'sweetcorn', unit: 'can', pricePerUnitDollars: 0.9 },
  { ingredient: 'chickpeas', unit: 'can', pricePerUnitDollars: 0.9 },
  { ingredient: 'kidney beans', unit: 'can', pricePerUnitDollars: 0.9 },
  { ingredient: 'black beans', unit: 'can', pricePerUnitDollars: 0.9 },
  { ingredient: 'beans', unit: 'can', pricePerUnitDollars: 0.85 },
  { ingredient: 'soy sauce', unit: 'tbsp', pricePerUnitDollars: 0.1 },
  { ingredient: 'olive oil', unit: 'tbsp', pricePerUnitDollars: 0.15 },
  { ingredient: 'vegetable oil', unit: 'tbsp', pricePerUnitDollars: 0.08 },
  { ingredient: 'mayonnaise', unit: 'tbsp', pricePerUnitDollars: 0.12 },
  { ingredient: 'peanut butter', unit: 'tbsp', pricePerUnitDollars: 0.18 },
  { ingredient: 'honey', unit: 'tbsp', pricePerUnitDollars: 0.2 },
  { ingredient: 'basil', unit: 'bunch', pricePerUnitDollars: 1.2 },
  { ingredient: 'chives', unit: 'tbsp', pricePerUnitDollars: 0.15 },
  { ingredient: 'cumin', unit: 'tsp', pricePerUnitDollars: 0.1 },
  { ingredient: 'curry powder', unit: 'tbsp', pricePerUnitDollars: 0.15 },
  { ingredient: 'chili powder', unit: 'tbsp', pricePerUnitDollars: 0.15 },
  { ingredient: 'paprika', unit: 'tsp', pricePerUnitDollars: 0.1 },
  { ingredient: 'vegetable stock', unit: 'l', pricePerUnitDollars: 0.5 },
]
