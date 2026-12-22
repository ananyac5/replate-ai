import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeUrgency,
  computeUrgencyBatch,
  NEUTRAL_TIME_COMPONENT,
  PERISHABILITY_MULTIPLIER,
  STORAGE_BASE_DAYS,
  STORAGE_RISK,
  URGENCY_WEIGHTS,
} from './index.ts'
import type { UrgencyInput } from './index.ts'

const REF = '2027-01-04'

function item(overrides: Partial<UrgencyInput> = {}): UrgencyInput {
  return {
    itemId: 1,
    name: 'spinach',
    quantity: 2,
    unit: 'cup',
    expiresOn: '2027-01-10',
    purchasedAt: '2027-01-01',
    storage: 'refrigerator',
    perishabilityHint: 2,
    ...overrides,
  }
}

function shelf(storage: UrgencyInput['storage'], hint: number): number {
  return Math.max(
    1,
    Math.round(
      (STORAGE_BASE_DAYS as Record<string, number>)[storage] *
        (PERISHABILITY_MULTIPLIER as readonly number[])[hint],
    ),
  )
}

describe('validation and gates', () => {
  it('treats negative quantity as invalidInput, not zeroQuantity', () => {
    const result = computeUrgency(item({ quantity: -3 }), REF)
    assert.equal(result.excludedReason, 'invalidInput')
    assert.equal(result.validationErrors.length > 0, true)
  })

  it('treats non-finite quantity as invalidInput', () => {
    const result = computeUrgency(item({ quantity: Number.NaN }), REF)
    assert.equal(result.excludedReason, 'invalidInput')
  })

  it('rejects impossible calendar dates', () => {
    assert.equal(
      computeUrgency(item({ expiresOn: '2027-02-30' }), REF).excludedReason,
      'invalidInput',
    )
    assert.equal(
      computeUrgency(item({ expiresOn: '2027-1-5' }), REF).excludedReason,
      'invalidInput',
    )
  })

  it('rejects expiry preceding purchase', () => {
    const result = computeUrgency(
      item({ purchasedAt: '2027-01-12' }),
      REF,
    )
    assert.equal(result.excludedReason, 'invalidInput')
  })

  it('rejects unknown storage and out-of-range hints', () => {
    assert.equal(
      computeUrgency(
        item({ storage: 'cupboard' as UrgencyInput['storage'] }),
        REF,
      ).excludedReason,
      'invalidInput',
    )
    assert.equal(
      computeUrgency(
        item({ perishabilityHint: 7 as UrgencyInput['perishabilityHint'] }),
        REF,
      ).excludedReason,
      'invalidInput',
    )
  })

  it('applies the exact-zero gate only to valid rows', () => {
    const result = computeUrgency(item({ quantity: 0 }), REF)
    assert.equal(result.excludedReason, 'zeroQuantity')
    assert.equal(result.score, 0)
    assert.equal(result.quantity, 0)
    assert.equal(result.unit, 'cup')
  })

  it('throws only for an invalid reference date', () => {
    assert.throws(() => computeUrgency(item(), 'not-a-date'), TypeError)
  })
})

describe('confirmed expiry scoring', () => {
  it('scores a same-day item as eligible with full time pressure', () => {
    const result = computeUrgency(item({ expiresOn: REF }), REF)
    assert.equal(result.eligible, true)
    assert.equal(result.requiresConfirmation, false)
    assert.equal(result.confidence, 'high')
    assert.equal(result.daysLeft, 0)
    assert.equal(result.components[0].rawValue, 100)
    assert.ok(result.score >= 60)
  })

  it('excludes a confirmed expired item', () => {
    const result = computeUrgency(item({ expiresOn: '2027-01-03' }), REF)
    assert.equal(result.expired, true)
    assert.equal(result.excludedReason, 'expired')
    assert.equal(result.score, 0)
    assert.equal(result.daysLeft, -1)
  })

  it('is monotonic as expiration approaches, holding storage and hint constant', () => {
    const storage: UrgencyInput['storage'] = 'refrigerator'
    const hint = 2 as UrgencyInput['perishabilityHint']
    const s = shelf(storage, hint)
    const scores: number[] = []
    for (const daysLeft of [s + 5, 10, 7, 5, 3, 1, 0]) {
      const expires = new Date(Date.UTC(2027, 0, 4) + daysLeft * 86_400_000)
        .toISOString()
        .slice(0, 10)
      scores.push(
        computeUrgency(item({ storage, perishabilityHint: hint, expiresOn: expires }), REF)
          .score,
      )
    }
    // Above the estimated shelf life the time component saturates at zero, so
    // urgency is non-decreasing overall and strictly increasing once the item
    // is inside its shelf-life window.
    for (let i = 1; i < scores.length; i += 1) {
      assert.ok(scores[i] >= scores[i - 1], `expected non-decreasing scores: ${scores}`)
    }
    const within: number[] = []
    for (const daysLeft of [Math.min(3, s - 1), 2, 1, 0]) {
      if (daysLeft < s) {
        const expires = new Date(Date.UTC(2027, 0, 4) + daysLeft * 86_400_000)
          .toISOString()
          .slice(0, 10)
        within.push(
          computeUrgency(item({ storage, perishabilityHint: hint, expiresOn: expires }), REF)
            .score,
        )
      }
    }
    for (let i = 1; i < within.length; i += 1) {
      assert.ok(within[i] > within[i - 1], `expected strictly increasing scores inside shelf life: ${within}`)
    }
  })

  it('keeps scores bounded within 0..100 across a grid', () => {
    const storageValues = ['pantry', 'refrigerator', 'freezer'] as const
    for (const storage of storageValues) {
      for (const hint of [0, 1, 2, 3] as const) {
        for (const daysLeft of [0, 1, 3, 10, 30, 200]) {
          const expires = new Date(Date.UTC(2027, 0, 4) + daysLeft * 86_400_000)
            .toISOString()
            .slice(0, 10)
          const result = computeUrgency(
            item({ storage, perishabilityHint: hint, expiresOn: expires }),
            REF,
          )
          assert.ok(result.score >= 0 && result.score <= 100)
        }
      }
    }
  })

  it('orders storage risk at the component level and shows its dual channel', () => {
    const shared = { expiresOn: '2027-01-08', perishabilityHint: 2 as const }
    const pantry = computeUrgency(item({ ...shared, storage: 'pantry' }), REF)
    const refrigerator = computeUrgency(
      item({ ...shared, storage: 'refrigerator' }),
      REF,
    )
    const freezer = computeUrgency(item({ ...shared, storage: 'freezer' }), REF)
    assert.ok(pantry.components[2].rawValue > refrigerator.components[2].rawValue)
    assert.ok(refrigerator.components[2].rawValue > freezer.components[2].rawValue)
    // Storage also extends estimated shelf life, so total scores are not globally
    // ordered across storage classes; assert that documented dual channel instead.
    assert.ok(
      (freezer.estimatedShelfLifeDays as number) >
        (pantry.estimatedShelfLifeDays as number),
    )
  })

  it('gives higher perishability higher urgency when the time component is equal', () => {
    // An expiry beyond every shelf-life estimate zeroes the time component for
    // all hints, leaving perishability as the only differing weighted input.
    const shared = { expiresOn: '2027-03-01', storage: 'pantry' as const }
    const low = computeUrgency(item({ ...shared, perishabilityHint: 0 }), REF)
    const mid = computeUrgency(item({ ...shared, perishabilityHint: 1 }), REF)
    const high = computeUrgency(item({ ...shared, perishabilityHint: 3 }), REF)
    assert.ok(low.components[1].rawValue < mid.components[1].rawValue)
    assert.ok(mid.components[1].rawValue < high.components[1].rawValue)
    assert.ok(high.score > low.score)
  })

  it('lets time dominate when modifiers are equal', () => {
    const shared = { storage: 'pantry' as const, perishabilityHint: 1 as const }
    const s = shelf('pantry', 1)
    const near = new Date(Date.UTC(2027, 0, 4)).toISOString().slice(0, 10)
    const far = new Date(Date.UTC(2027, 0, 4) + (s + 5) * 86_400_000)
      .toISOString()
      .slice(0, 10)
    const nearResult = computeUrgency(
      item({ ...shared, expiresOn: near }),
      REF,
    )
    const farResult = computeUrgency(
      item({ ...shared, expiresOn: far }),
      REF,
    )
    assert.ok(nearResult.score > farResult.score)
  })
})

describe('missing-date handling', () => {
  it('estimates from purchasedAt and requires confirmation', () => {
    const result = computeUrgency(item({ expiresOn: null }), REF)
    assert.equal(result.confidence, 'estimated')
    assert.equal(result.requiresConfirmation, true)
    assert.equal(result.eligible, false)
    assert.equal(typeof result.estimatedDaysLeft, 'number')
    assert.ok(result.assumptions.some((a) => a.includes('never food-safety')))
  })

  it('flags overdue estimates without clipping and keeps them out of automatic allocation', () => {
    const result = computeUrgency(
      item({
        expiresOn: null,
        purchasedAt: '2026-12-05',
        storage: 'refrigerator',
        perishabilityHint: 3,
      }),
      REF,
    )
    const s = shelf('refrigerator', 3)
    assert.equal(result.overdueEstimate, true)
    assert.ok((result.estimatedDaysLeft as number) < 0)
    assert.equal(result.estimatedDaysLeft, s - 30)
    assert.equal(result.components[0].rawValue, 100)
    assert.equal(result.requiresConfirmation, true)
    assert.equal(result.eligible, false)
    assert.equal(result.expired, false)
    assert.equal(result.excludedReason, undefined)
  })

  it('uses the neutral time component with original weights when no dates exist', () => {
    const result = computeUrgency(
      item({ expiresOn: null, purchasedAt: null, storage: 'pantry', perishabilityHint: 1 }),
      REF,
    )
    assert.equal(result.confidence, 'low')
    assert.equal(result.requiresConfirmation, true)
    assert.equal(result.components[0].rawValue, NEUTRAL_TIME_COMPONENT)
    const p = (100 * 1) / 3
    const r = 100 * (STORAGE_RISK as Record<string, number>)['pantry']
    const expected = Math.round(
      URGENCY_WEIGHTS.timeToExpiry * NEUTRAL_TIME_COMPONENT +
        URGENCY_WEIGHTS.perishability * p +
        URGENCY_WEIGHTS.storageRisk * r,
    )
    assert.equal(result.score, expected)
  })
})

describe('determinism, boundaries, batches, and units', () => {
  it('produces identical results across repeated calls', () => {
    const a = computeUrgency(item(), REF)
    const b = computeUrgency(item(), REF)
    assert.deepStrictEqual(a, b)
  })

  it('computes UTC calendar boundaries correctly, including leap-year windows', () => {
    const result = computeUrgency(
      item({ expiresOn: '2028-03-01' }),
      '2028-02-28',
    )
    assert.equal(result.daysLeft, 2)
  })

  it('sorts eligible, confirmation, and excluded buckets deterministically', () => {
    const inputs: UrgencyInput[] = [
      item({ itemId: 3, expiresOn: '2027-01-06' }),
      item({ itemId: 1, expiresOn: REF }),
      item({ itemId: 2, expiresOn: '2027-01-05' }),
      item({ itemId: 9, expiresOn: '2027-01-02' }),
      item({ itemId: 8, quantity: 0 }),
      item({ itemId: 7, expiresOn: null, purchasedAt: null }),
      item({ itemId: 6, quantity: -1 }),
      item({ itemId: 5, expiresOn: null }),
    ]
    const first = computeUrgencyBatch(inputs, REF)
    const second = computeUrgencyBatch(inputs, REF)
    assert.deepStrictEqual(first, second)
    assert.equal(first.eligible.length, 3)
    assert.equal(first.requiresConfirmation.length, 2)
    assert.equal(first.excluded.length, 3)
    for (let i = 1; i < first.eligible.length; i += 1) {
      assert.ok(first.eligible[i - 1].score >= first.eligible[i].score)
    }
    assert.deepEqual(
      first.excluded.map((x) => x.excludedReason),
      ['expired', 'invalidInput', 'zeroQuantity'],
    )
  })

  it('is independent of quantity units and echoes validated quantity and unit', () => {
    const kg = computeUrgency(item({ quantity: 2, unit: 'kg' }), REF)
    const pieces = computeUrgency(item({ quantity: 7, unit: 'piece' }), REF)
    assert.equal(kg.score, pieces.score)
    assert.equal(kg.quantity, 2)
    assert.equal(kg.unit, 'kg')
    assert.equal(pieces.quantity, 7)
    assert.equal(pieces.unit, 'piece')
  })
})
