import { milliFromNumber } from '../allocation/rational.ts'
import { isCanonicalUnit } from '../allocation/units.ts'
import type { OptimizerProfile } from '../optimizer/index.ts'
import type { ProcessedEventRecord, ReplanEvent, ReplanInventoryBatch } from './types.ts'

function idKey(id: string | number): string {
  return String(id)
}

// Canonical, order-independent fingerprint of an event payload (excludes eventId
// and occurredAt, which are identity/ordering, not payload). Lets conflicting
// reuses of one eventId be detected across successive replans.
export function fingerprintEvent(e: ReplanEvent): string {
  switch (e.kind) {
    case 'inventoryAdded':
      return `inventoryAdded|${e.occurredAt}|${idKey(e.batch.itemId)}|${e.batch.ingredientName}|${e.batch.quantity}|${e.batch.unit}|${e.batch.expiresOn}`
    case 'consumption':
      return `consumption|${e.occurredAt}|${idKey(e.itemId)}|${e.quantity}|${e.unit}`
    case 'mealSkipped':
      return `mealSkipped|${e.occurredAt}|${idKey(e.slotId)}`
    case 'budgetChanged':
      return `budgetChanged|${e.occurredAt}|${e.newBudgetDollars}`
    case 'dietaryChanged':
      return `dietaryChanged|${e.occurredAt}|${[...e.constraints].map((c) => c.trim().toLowerCase()).sort().join(',')}`
    case 'urgencyChanged':
      return `urgencyChanged|${e.occurredAt}`
  }
}

const DATE_TIME_OK = (s: string): boolean => typeof s === 'string' && !Number.isNaN(Date.parse(s))

// A candidate (occurredAt, eventId) beats the incumbent iff its timestamp is
// strictly later, or equal with a lexicographically greater eventId. Equal
// timestamp and equal id cannot happen for two distinct winners.
function winsOrdering(
  candidateAt: string,
  candidateId: string,
  incumbentAt: string,
  incumbentId: string | null,
): boolean {
  const ca = Date.parse(candidateAt)
  const ia = Date.parse(incumbentAt)
  if (ca !== ia) return ca > ia
  if (incumbentId === null) return true
  return candidateId > incumbentId
}

const KIND_RANK: Record<ReplanEvent['kind'], number> = {
  inventoryAdded: 0,
  consumption: 1,
  mealSkipped: 2,
  budgetChanged: 3,
  dietaryChanged: 4,
  urgencyChanged: 5,
}

export interface FoldResult {
  currentInventory: ReplanInventoryBatch[]
  profile: OptimizerProfile
  budgetChanged: boolean
  newBudgetDollars: number | null
  skippedSlotIds: Array<string | number>
  appliedEventIds: string[]
  conflictingEventIds: string[]
  supersededEventIds: string[]
  nextProcessedEvents: ProcessedEventRecord[]
  lastBudgetChangeAt: string | null
  lastDietaryChangeAt: string | null
  lastBudgetEventId: string | null
  lastDietaryEventId: string | null
  urgencyRecompute: boolean
  warnings: string[]
  invalidConsumption: boolean
}

// Deterministic left fold of events onto the snapshot. Pure: never mutates inputs.
export interface PriorOrdering {
  lastBudgetChangeAt: string | null
  lastBudgetEventId: string | null
  lastDietaryChangeAt: string | null
  lastDietaryEventId: string | null
}

export function foldEvents(
  snapshotBatches: ReplanInventoryBatch[],
  processed: ProcessedEventRecord[],
  profile: OptimizerProfile,
  events: ReplanEvent[],
  prior?: PriorOrdering,
): FoldResult {
  const warnings: string[] = []
  const processedById = new Map(processed.map((p) => [p.eventId, p.fingerprint]))
  const appliedEventIds: string[] = []
  const conflictingEventIds: string[] = []
  const supersededEventIds: string[] = []
  const nextProcessed: ProcessedEventRecord[] = [...processed]

  // Validate and sort deterministically: occurredAt asc, kind rank, eventId.
  // First pass: compute fingerprints and detect within-batch ID conflicts in an
  // ORDER-INDEPENDENT way. An eventId with two or more distinct fingerprints in
  // the batch is a conflict and ALL of its occurrences are rejected, regardless
  // of order. Identical duplicates (same id AND same fingerprint) collapse to a
  // single application.
  const fpById = new Map<string, Set<string>>()
  const malformed = new Set<string>()
  for (const e of events) {
    if (!DATE_TIME_OK(e.occurredAt)) {
      malformed.add(e.eventId)
      warnings.push(`event ${e.eventId} dropped: malformed occurredAt`)
      continue
    }
    const set = fpById.get(e.eventId) ?? new Set<string>()
    set.add(fingerprintEvent(e))
    fpById.set(e.eventId, set)
  }
  const conflictedIds = new Set<string>()
  for (const [id, fps] of fpById) {
    if (fps.size > 1) {
      conflictedIds.add(id)
      conflictingEventIds.push(id)
      warnings.push(`event ${id} rejected: conflicting payloads share one eventId`)
    }
  }

  const batchFingerprints = new Map<string, string>()
  const seenIdentical = new Set<string>()
  const usable: ReplanEvent[] = []
  for (const e of events) {
    if (malformed.has(e.eventId) || conflictedIds.has(e.eventId)) continue
    // Collapse identical duplicates within the batch to exactly one application.
    if (seenIdentical.has(e.eventId)) {
      warnings.push(`event ${e.eventId} deduplicated: identical duplicate in the same batch applied once`)
      continue
    }
    seenIdentical.add(e.eventId)
    batchFingerprints.set(e.eventId, fingerprintEvent(e))
    usable.push(e)
  }
  const ordered = [...usable].sort((a, b) => {
    const ta = Date.parse(a.occurredAt)
    const tb = Date.parse(b.occurredAt)
    if (ta !== tb) return ta - tb
    if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] - KIND_RANK[b.kind]
    return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0
  })

  // Working inventory as milli balances, keyed by itemId.
  const batchById = new Map<string, ReplanInventoryBatch>()
  const balanceMilli = new Map<string, bigint>()
  for (const b of snapshotBatches) {
    batchById.set(idKey(b.itemId), { ...b })
    balanceMilli.set(idKey(b.itemId), milliFromNumber(b.quantity) ?? BigInt('0'))
  }

  const skippedSlotIds: Array<string | number> = []
  let workingProfile: OptimizerProfile = { ...profile, dietaryConstraints: [...profile.dietaryConstraints] }
  let newBudgetDollars: number | null = null
  let budgetChanged = false
  // Seed event ordering from priorState so a previously-unseen event that is
  // OLDER than a setting established in an earlier replan cannot overwrite it.
  // These seeds are never emitted as superseded (they belong to prior calls).
  let lastBudgetChangeAt: string | null = prior?.lastBudgetChangeAt ?? null
  let lastDietaryChangeAt: string | null = prior?.lastDietaryChangeAt ?? null
  let lastBudgetEventId: string | null = prior?.lastBudgetEventId ?? null
  let lastDietaryEventId: string | null = prior?.lastDietaryEventId ?? null
  const seedBudgetEventId = prior?.lastBudgetEventId ?? null
  const seedDietaryEventId = prior?.lastDietaryEventId ?? null
  let urgencyRecompute = false
  let invalidConsumption = false

  for (const e of ordered) {
    // Cross-replan idempotency: already-processed id.
    const priorFp = processedById.get(e.eventId)
    if (priorFp !== undefined) {
      if (priorFp !== (batchFingerprints.get(e.eventId) as string)) {
        conflictingEventIds.push(e.eventId)
        warnings.push(`event ${e.eventId} rejected: payload differs from the already-processed event of the same id`)
      }
      // Either way, do not re-apply.
      continue
    }

    switch (e.kind) {
      case 'inventoryAdded': {
        const key = idKey(e.batch.itemId)
        if (batchById.has(key)) {
          warnings.push(`inventoryAdded ${e.eventId} ignored: itemId ${key} already present`)
          break
        }
        const milli = milliFromNumber(e.batch.quantity)
        if (milli === null || milli < BigInt('0') || !isCanonicalUnit(e.batch.unit)) {
          warnings.push(`inventoryAdded ${e.eventId} rejected: malformed quantity or unit`)
          break
        }
        batchById.set(key, { ...e.batch })
        balanceMilli.set(key, milli)
        appliedEventIds.push(e.eventId)
        nextProcessed.push({ eventId: e.eventId, fingerprint: batchFingerprints.get(e.eventId) as string })
        break
      }
      case 'consumption': {
        const key = idKey(e.itemId)
        const current = balanceMilli.get(key)
        const existing = batchById.get(key)
        const milli = milliFromNumber(e.quantity)
        // Reject invalid or excessive consumption explicitly; do NOT clamp.
        if (current === undefined || existing === undefined) {
          invalidConsumption = true
          warnings.push(`consumption ${e.eventId} rejected: unknown itemId ${key}`)
          break
        }
        if (milli === null || milli <= BigInt('0')) {
          invalidConsumption = true
          warnings.push(`consumption ${e.eventId} rejected: non-positive or malformed quantity`)
          break
        }
        if (!isCanonicalUnit(e.unit) || e.unit !== existing.unit) {
          invalidConsumption = true
          warnings.push(`consumption ${e.eventId} rejected: unit must equal the batch unit (${existing.unit})`)
          break
        }
        if (milli > current) {
          invalidConsumption = true
          warnings.push(`consumption ${e.eventId} rejected: quantity exceeds the recorded balance`)
          break
        }
        balanceMilli.set(key, current - milli)
        appliedEventIds.push(e.eventId)
        nextProcessed.push({ eventId: e.eventId, fingerprint: batchFingerprints.get(e.eventId) as string })
        break
      }
      case 'mealSkipped': {
        skippedSlotIds.push(e.slotId)
        appliedEventIds.push(e.eventId)
        nextProcessed.push({ eventId: e.eventId, fingerprint: batchFingerprints.get(e.eventId) as string })
        break
      }
      case 'budgetChanged': {
        // Last-writer wins by occurredAt; equal timestamps break deterministically
        // by the greater eventId. A seed from a prior replan is never emitted as
        // superseded. An event that does not win is marked superseded (it cannot
        // overwrite a newer setting, including one from an earlier replan).
        if (lastBudgetChangeAt !== null && !winsOrdering(e.occurredAt, e.eventId, lastBudgetChangeAt, lastBudgetEventId)) {
          supersededEventIds.push(e.eventId)
        } else {
          if (lastBudgetEventId !== null && lastBudgetEventId !== seedBudgetEventId) supersededEventIds.push(lastBudgetEventId)
          newBudgetDollars = e.newBudgetDollars
          budgetChanged = true
          lastBudgetChangeAt = e.occurredAt
          lastBudgetEventId = e.eventId
        }
        appliedEventIds.push(e.eventId)
        nextProcessed.push({ eventId: e.eventId, fingerprint: batchFingerprints.get(e.eventId) as string })
        break
      }
      case 'dietaryChanged': {
        if (lastDietaryChangeAt !== null && !winsOrdering(e.occurredAt, e.eventId, lastDietaryChangeAt, lastDietaryEventId)) {
          supersededEventIds.push(e.eventId)
        } else {
          if (lastDietaryEventId !== null && lastDietaryEventId !== seedDietaryEventId) supersededEventIds.push(lastDietaryEventId)
          workingProfile = { ...workingProfile, dietaryConstraints: [...e.constraints] }
          lastDietaryChangeAt = e.occurredAt
          lastDietaryEventId = e.eventId
        }
        appliedEventIds.push(e.eventId)
        nextProcessed.push({ eventId: e.eventId, fingerprint: batchFingerprints.get(e.eventId) as string })
        break
      }
      case 'urgencyChanged': {
        urgencyRecompute = true
        appliedEventIds.push(e.eventId)
        nextProcessed.push({ eventId: e.eventId, fingerprint: batchFingerprints.get(e.eventId) as string })
        break
      }
    }
  }

  const currentInventory: ReplanInventoryBatch[] = []
  for (const [key, b] of batchById) {
    const milli = balanceMilli.get(key) ?? BigInt('0')
    currentInventory.push({ ...b, quantity: Number(milli) / 1000 })
  }
  currentInventory.sort((a, b) => (idKey(a.itemId) < idKey(b.itemId) ? -1 : idKey(a.itemId) > idKey(b.itemId) ? 1 : 0))

  return {
    currentInventory,
    profile: workingProfile,
    budgetChanged,
    newBudgetDollars,
    skippedSlotIds,
    appliedEventIds,
    conflictingEventIds,
    supersededEventIds,
    nextProcessedEvents: nextProcessed,
    lastBudgetChangeAt,
    lastDietaryChangeAt,
    lastBudgetEventId,
    lastDietaryEventId,
    urgencyRecompute,
    warnings,
    invalidConsumption,
  }
}
