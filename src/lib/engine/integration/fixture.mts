// Shared, deterministic fixtures for the integrated engine tests. Uses only the
// real public engine exports. No randomness, no I/O.
import type {
  CandidateRecipe,
  OptimizerProfile,
  OptimizerSlot,
} from '../optimizer/index.ts'
import type { InventorySnapshot, ReplanInventoryBatch } from '../replanning/index.ts'

export const REF = '2027-01-10' // Sunday

export function profile(o: Partial<OptimizerProfile> = {}): OptimizerProfile {
  return { budgetAmount: 45, budgetPeriod: 'weekly', householdSize: 1, dietaryConstraints: ['vegetarian'], ...o }
}

// Seven dinner slots d1..d7, one per day from the reference date.
export function weekSlots(): OptimizerSlot[] {
  return [
    { slotId: 'd1', date: '2027-01-10', servings: 1 },
    { slotId: 'd2', date: '2027-01-11', servings: 1 },
    { slotId: 'd3', date: '2027-01-12', servings: 1 },
    { slotId: 'd4', date: '2027-01-13', servings: 1 },
    { slotId: 'd5', date: '2027-01-14', servings: 2 }, // servings scaling
    { slotId: 'd6', date: '2027-01-15', servings: 1 },
    { slotId: 'd7', date: '2027-01-16', servings: 1 },
  ]
}

// Mixed units, expiry dates, storage, perishability.
export function weekInventory(): ReplanInventoryBatch[] {
  return [
    { itemId: 'rice', ingredientName: 'rice', quantity: 2, unit: 'kg', expiresOn: '2027-02-15', storage: 'pantry', perishabilityHint: 0, urgency: { score: 20, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 36 } },
    { itemId: 'spinach', ingredientName: 'spinach', quantity: 300, unit: 'g', expiresOn: '2027-01-12', storage: 'refrigerator', perishabilityHint: 3, urgency: { score: 95, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 2 } },
    { itemId: 'eggs', ingredientName: 'eggs', quantity: 12, unit: 'piece', expiresOn: '2027-01-18', storage: 'refrigerator', perishabilityHint: 2, urgency: { score: 55, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 8 } },
    { itemId: 'milk', ingredientName: 'milk', quantity: 1, unit: 'l', expiresOn: '2027-01-11', storage: 'refrigerator', perishabilityHint: 2, urgency: { score: 80, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 1 } },
    { itemId: 'beans', ingredientName: 'canned_beans', quantity: 3, unit: 'can', expiresOn: '2027-06-01', storage: 'pantry', perishabilityHint: 0, urgency: { score: 10, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 142 } },
    { itemId: 'tofu', ingredientName: 'tofu', quantity: 400, unit: 'g', expiresOn: '2027-01-14', storage: 'refrigerator', perishabilityHint: 2, urgency: { score: 70, eligible: true, requiresConfirmation: false, expired: false, daysLeft: 4 } },
  ]
}

export function recipes(): CandidateRecipe[] {
  return [
    { recipeId: 'omelette', title: 'Spinach omelette', compatibleWith: ['vegetarian'], ingredients: [{ name: 'eggs', quantity: 2, unit: 'piece' }, { name: 'spinach', quantity: 100, unit: 'g' }] },
    { recipeId: 'tofu_bowl', title: 'Tofu rice bowl', compatibleWith: ['vegetarian'], ingredients: [{ name: 'tofu', quantity: 150, unit: 'g' }, { name: 'rice', quantity: 0.2, unit: 'kg' }] },
    { recipeId: 'burrito', title: 'Bean burrito bowl', compatibleWith: ['vegetarian'], ingredients: [{ name: 'canned_beans', quantity: 1, unit: 'can' }, { name: 'rice', quantity: 0.2, unit: 'kg' }] },
    { recipeId: 'porridge', title: 'Milk porridge', compatibleWith: ['vegetarian'], ingredients: [{ name: 'milk', quantity: 0.25, unit: 'l' }, { name: 'rice', quantity: 0.1, unit: 'kg' }] },
    { recipeId: 'chicken_bowl', title: 'Chicken bowl', conflictsWith: ['vegetarian'], ingredients: [{ name: 'rice', quantity: 0.2, unit: 'kg' }] },
  ]
}

// Price book covers rice/eggs/tofu/beans; MILK IS DELIBERATELY UNPRICED.
export function priceBook() {
  return {
    entries: [
      { ingredientKey: 'rice', unit: 'kg' as const, pricePerUnitDollars: 2 },
      { ingredientKey: 'eggs', unit: 'piece' as const, pricePerUnitDollars: 0.3 },
      { ingredientKey: 'tofu', unit: 'g' as const, pricePerUnitDollars: 0.01 },
      { ingredientKey: 'canned_beans', unit: 'can' as const, pricePerUnitDollars: 1.2 },
    ],
  }
}

export function snapshot(o: Partial<InventorySnapshot> = {}): InventorySnapshot {
  return { snapshotVersion: 1, processedEvents: [], batches: weekInventory(), ...o }
}
