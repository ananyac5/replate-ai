export type Storage = 'pantry' | 'refrigerator' | 'freezer'
export type PerishabilityHint = 0 | 1 | 2 | 3

export interface UrgencyInput {
  itemId: string | number
  name: string
  quantity: number
  unit: string
  expiresOn?: string | null
  purchasedAt?: string | null
  storage: Storage
  perishabilityHint: PerishabilityHint
}

export type UrgencyComponentKey = 'timeToExpiry' | 'perishability' | 'storageRisk'

export interface UrgencyComponent {
  key: UrgencyComponentKey
  rawValue: number
  weight: number
  weighted: number
  detail: string
}

export type ExcludedReason = 'expired' | 'zeroQuantity' | 'invalidInput'
export type Confidence = 'high' | 'estimated' | 'low'

export interface UrgencyResult {
  itemId: string | number
  score: number
  expired: boolean
  eligible: boolean
  requiresConfirmation: boolean
  excludedReason?: ExcludedReason
  confidence: Confidence
  daysLeft?: number
  estimatedDaysLeft?: number
  estimatedShelfLifeDays?: number
  overdueEstimate?: boolean
  components: UrgencyComponent[]
  assumptions: string[]
  validationErrors: string[]
  quantity: number
  unit: string
}

export interface UrgencyBatchResult {
  eligible: UrgencyResult[]
  requiresConfirmation: UrgencyResult[]
  excluded: UrgencyResult[]
}
