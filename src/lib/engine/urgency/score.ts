import {
  MIN_SHELF_LIFE_DAYS,
  NEUTRAL_TIME_COMPONENT,
  PERISHABILITY_MULTIPLIER,
  STORAGE_BASE_DAYS,
  STORAGE_RISK,
  URGENCY_WEIGHTS,
} from './constants.ts'
import type {
  PerishabilityHint,
  Storage,
  UrgencyBatchResult,
  UrgencyComponent,
  UrgencyInput,
  UrgencyResult,
} from './types.ts'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const STORAGES: readonly Storage[] = ['pantry', 'refrigerator', 'freezer']
const DAY_MS = 86_400_000

interface ParsedDate {
  iso: string
  utc: Date
}

function parseStrictDate(value: unknown): ParsedDate | null {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const utc = new Date(Date.UTC(y, m - 1, d))
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() !== m - 1 ||
    utc.getUTCDate() !== d
  ) {
    return null
  }
  return { iso: value, utc }
}

function utcMidnightOf(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
}

function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function shelfLifeDays(storage: Storage, hint: PerishabilityHint): number {
  return Math.max(
    MIN_SHELF_LIFE_DAYS,
    Math.round(STORAGE_BASE_DAYS[storage] * PERISHABILITY_MULTIPLIER[hint]),
  )
}

function component(
  key: UrgencyComponent['key'],
  rawValue: number,
  weight: number,
  detail: string,
): UrgencyComponent {
  return { key, rawValue, weight, weighted: rawValue * weight, detail }
}

function finalizeScore(
  base: Omit<UrgencyResult, 'score'>,
  t: number,
  p: number,
  r: number,
): UrgencyResult {
  const score = Math.round(
    clamp(
      URGENCY_WEIGHTS.timeToExpiry * t +
        URGENCY_WEIGHTS.perishability * p +
        URGENCY_WEIGHTS.storageRisk * r,
      0,
      100,
    ),
  )
  return { ...base, score }
}

function invalidResult(
  input: UrgencyInput,
  errors: string[],
): UrgencyResult {
  const quantity =
    typeof input.quantity === 'number' && Number.isFinite(input.quantity)
      ? input.quantity
      : 0
  const unit = typeof input.unit === 'string' ? input.unit.trim() : ''
  return {
    itemId: input.itemId,
    score: 0,
    expired: false,
    eligible: false,
    requiresConfirmation: false,
    excludedReason: 'invalidInput',
    confidence: 'low',
    components: [],
    assumptions: [],
    validationErrors: errors,
    quantity,
    unit,
  }
}

function exclusionResult(
  input: UrgencyInput,
  reason: Exclude<UrgencyResult['excludedReason'], 'invalidInput'>,
  extra: Partial<UrgencyResult> = {},
): UrgencyResult {
  const quantity =
    typeof input.quantity === 'number' && Number.isFinite(input.quantity)
      ? input.quantity
      : 0
  const unit = typeof input.unit === 'string' ? input.unit.trim() : ''
  return {
    itemId: input.itemId,
    score: 0,
    expired: reason === 'expired',
    eligible: false,
    requiresConfirmation: false,
    excludedReason: reason,
    confidence: reason === 'expired' ? 'high' : 'low',
    components: [],
    assumptions: [],
    validationErrors: [],
    quantity,
    unit,
    ...extra,
  }
}

export function computeUrgency(
  input: UrgencyInput,
  referenceDate: string | Date,
): UrgencyResult {
  // The reference date is a programmer-supplied input; invalid values are
  // programmer errors and throw rather than degrade into a data-shaped result.
  let reference: ParsedDate | null = null
  if (typeof referenceDate === 'string') {
    reference = parseStrictDate(referenceDate)
  } else if (referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime())) {
    const utc = utcMidnightOf(referenceDate)
    const iso = utc.toISOString().slice(0, 10)
    reference = parseStrictDate(iso)
  }
  if (reference === null) {
    throw new TypeError(
      'computeUrgency requires a valid reference date (yyyy-mm-dd string or Date, evaluated in UTC)',
    )
  }

  const errors: string[] = []
  const quantityRaw = input.quantity
  if (
    typeof quantityRaw !== 'number' ||
    !Number.isFinite(quantityRaw) ||
    quantityRaw < 0
  ) {
    errors.push('quantity must be a finite non-negative number')
  }
  if (typeof input.unit !== 'string' || input.unit.trim().length === 0) {
    errors.push('unit must be a non-empty string')
  }
  const storage = input.storage as Storage
  if (!STORAGES.includes(storage)) {
    errors.push('storage must be one of pantry, refrigerator, freezer')
  }
  const hint = input.perishabilityHint as PerishabilityHint
  if (
    typeof hint !== 'number' ||
    !Number.isInteger(hint) ||
    hint < 0 ||
    hint > 3
  ) {
    errors.push('perishabilityHint must be an integer between 0 and 3')
  }
  const expires = input.expiresOn == null ? null : parseStrictDate(input.expiresOn)
  if (input.expiresOn != null && expires === null) {
    errors.push('expiresOn must be a valid calendar date formatted yyyy-mm-dd')
  }
  const purchased =
    input.purchasedAt == null ? null : parseStrictDate(input.purchasedAt)
  if (input.purchasedAt != null && purchased === null) {
    errors.push('purchasedAt must be a valid calendar date formatted yyyy-mm-dd')
  }
  if (expires !== null && purchased !== null && expires.utc < purchased.utc) {
    errors.push('expiresOn must not precede purchasedAt')
  }

  if (errors.length > 0) {
    return invalidResult(input, errors)
  }

  const quantity = quantityRaw as number
  const unit = (input.unit as string).trim()
  const hintValue = hint as PerishabilityHint
  const storageValue = storage as Storage

  // Negative and non-finite quantities are already invalid; the exact-zero gate
  // applies only to otherwise valid rows.
  if (quantity === 0) {
    return exclusionResult(input, 'zeroQuantity', { quantity, unit })
  }

  const shelf = shelfLifeDays(storageValue, hintValue)
  const p = (100 * hintValue) / 3
  const r = 100 * STORAGE_RISK[storageValue]

  if (expires !== null) {
    const daysLeft = daysBetween(reference.utc, expires.utc)
    if (daysLeft < 0) {
      return exclusionResult(input, 'expired', {
        confidence: 'high',
        daysLeft,
        quantity,
        unit,
      })
    }
    const t = (100 * clamp((shelf - daysLeft) / shelf, 0, 1))
    return finalizeScore(
      {
        itemId: input.itemId,
        expired: false,
        eligible: true,
        requiresConfirmation: false,
        excludedReason: undefined,
        confidence: 'high',
        daysLeft,
        estimatedShelfLifeDays: shelf,
        components: [
          component(
            'timeToExpiry',
            t,
            URGENCY_WEIGHTS.timeToExpiry,
            `expires in ${daysLeft} day(s) against an estimated ${shelf}-day shelf life`,
          ),
          component(
            'perishability',
            p,
            URGENCY_WEIGHTS.perishability,
            `perishability hint ${hintValue} of 3`,
          ),
          component(
            'storageRisk',
            r,
            URGENCY_WEIGHTS.storageRisk,
            `stored in ${storageValue}`,
          ),
        ],
        assumptions: [
          'expiresOn is treated as the last planned-use day, not a food-safety boundary',
        ],
        validationErrors: [],
        quantity,
        unit,
      },
      t,
      p,
      r,
    )
  }

  if (purchased !== null) {
    const daysSincePurchase = daysBetween(purchased.utc, reference.utc)
    const estimatedDaysLeft = shelf - daysSincePurchase // intentionally not clipped
    const overdueEstimate = estimatedDaysLeft < 0
    const effective = clamp(estimatedDaysLeft, 0, shelf)
    const t = overdueEstimate ? 100 : (100 * (shelf - effective)) / shelf
    return finalizeScore(
      {
        itemId: input.itemId,
        expired: false,
        eligible: false,
        requiresConfirmation: true,
        excludedReason: undefined,
        confidence: 'estimated',
        estimatedDaysLeft,
        estimatedShelfLifeDays: shelf,
        overdueEstimate,
        components: [
          component(
            'timeToExpiry',
            t,
            URGENCY_WEIGHTS.timeToExpiry,
            overdueEstimate
              ? `estimated ${Math.abs(estimatedDaysLeft)} day(s) past the estimated ${shelf}-day shelf life; flagged for user confirmation and excluded from automatic allocation`
              : `estimated ${estimatedDaysLeft} day(s) remaining from a ${shelf}-day estimated shelf life`,
          ),
          component(
            'perishability',
            p,
            URGENCY_WEIGHTS.perishability,
            `perishability hint ${hintValue} of 3`,
          ),
          component(
            'storageRisk',
            r,
            URGENCY_WEIGHTS.storageRisk,
            `stored in ${storageValue}`,
          ),
        ],
        assumptions: [
          'no expiry date; urgency estimated from purchasedAt and an uncalibrated shelf-life heuristic',
          'estimated shelf-life assumptions are planning heuristics only and never food-safety guarantees',
        ],
        validationErrors: [],
        quantity,
        unit,
      },
      t,
      p,
      r,
    )
  }

  // No expiry information at all: informational scoring retains the neutral
  // time component with the original weights; the item requires user
  // confirmation before any automatic allocation.
  const t = NEUTRAL_TIME_COMPONENT
  return finalizeScore(
    {
      itemId: input.itemId,
      expired: false,
      eligible: false,
      requiresConfirmation: true,
      excludedReason: undefined,
      confidence: 'low',
      estimatedShelfLifeDays: shelf,
      components: [
        component(
          'timeToExpiry',
          t,
          URGENCY_WEIGHTS.timeToExpiry,
          'no expiry or purchase date; neutral informational time component',
        ),
        component(
          'perishability',
          p,
          URGENCY_WEIGHTS.perishability,
          `perishability hint ${hintValue} of 3`,
        ),
        component(
          'storageRisk',
          r,
          URGENCY_WEIGHTS.storageRisk,
          `stored in ${storageValue}`,
        ),
      ],
      assumptions: [
        'no expiry or purchase date available; time component is neutral and informational',
        'storage and perishability also shape the estimated shelf life used elsewhere; all constants are uncalibrated heuristics',
      ],
      validationErrors: [],
      quantity,
      unit,
    },
    t,
    p,
    r,
  )
}

function compareResults(a: UrgencyResult, b: UrgencyResult): number {
  if (b.score !== a.score) return b.score - a.score
  return String(a.itemId).localeCompare(String(b.itemId), 'en', {
    numeric: true,
  })
}

export function computeUrgencyBatch(
  inputs: UrgencyInput[],
  referenceDate: string | Date,
): UrgencyBatchResult {
  const eligible: UrgencyResult[] = []
  const requiresConfirmation: UrgencyResult[] = []
  const excluded: UrgencyResult[] = []
  for (const input of inputs) {
    const result = computeUrgency(input, referenceDate)
    if (!result.eligible && !result.requiresConfirmation) excluded.push(result)
    else if (result.eligible) eligible.push(result)
    else requiresConfirmation.push(result)
  }
  eligible.sort(compareResults)
  requiresConfirmation.sort(compareResults)
  excluded.sort((a, b) => {
    const reasonOrder = String(a.excludedReason ?? '').localeCompare(
      String(b.excludedReason ?? ''),
    )
    return reasonOrder !== 0 ? reasonOrder : compareResults(a, b)
  })
  return { eligible, requiresConfirmation, excluded }
}
