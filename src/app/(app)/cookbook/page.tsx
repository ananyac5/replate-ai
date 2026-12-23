
import type { Metadata } from 'next'
import { STARTER_RECIPES } from '../../../lib/app/starter-recipes.ts'
import { CookbookClient } from './CookbookClient.tsx'

export const metadata: Metadata = {
  title: 'Cookbook · RePlate AI',
  description: 'Discover delicious meals for your everyday kitchen.',
}

export default function CookbookPage() {
  return <CookbookClient recipes={STARTER_RECIPES} />
}
