import type { Metadata } from 'next'
import { createHash } from 'node:crypto'
import {
  getAppContext,
  getProfile,
  listInventory,
  todayUtc,
} from '../../../lib/app/index.ts'
import { STARTER_RECIPES } from '../../../lib/app/starter-recipes.ts'
import { buildCookbookRecommendations } from '../../../lib/app/cookbook-recommendations.ts'
import { CookbookClient } from './CookbookClient.tsx'

export const metadata: Metadata = {
  title: 'Cookbook · RePlate AI',
  description: 'Discover delicious meals for your everyday kitchen.',
}

export default async function CookbookPage() {
  const ctx = await getAppContext()

  const accountKey = ctx
    ? createHash('sha256').update(ctx.userId).digest('hex')
    : null

  const [profileRes, inventoryRes] = ctx
    ? await Promise.all([
        getProfile(ctx),
        listInventory(ctx),
      ])
    : [null, null]

  const profile =
    profileRes?.ok ? profileRes.data : null

  const inventory =
    inventoryRes?.ok ? inventoryRes.data : null

  const recommendations = buildCookbookRecommendations(
    STARTER_RECIPES,
    inventory,
    profile?.dietaryConstraints ?? null,
    todayUtc(),
  )

  return (
    <CookbookClient
      key={accountKey ?? 'preview'}
      recipes={STARTER_RECIPES}
      accountKey={accountKey}
      recommendations={recommendations}
    />
  )
}