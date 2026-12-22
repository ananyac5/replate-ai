import { ceilCents } from './money.ts'
import { convert, factor, isCanonicalUnit, type Unit } from '../allocation/units.ts'
import { milliFromNumber } from '../allocation/rational.ts'
import type { PriceBook } from './types.ts'

export interface PriceLookup {
  unit: Unit
  centsPerUnitNum: bigint
  centsPerUnitDen: bigint
}

function dollarsPerUnitToRational(value: number): { num: bigint; den: bigint } | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const s = String(value)
  if (!/^\d+(\.\d{1,6})?$/.test(s)) return null
  const [intPart, fracPart = ''] = s.split('.') as [string, string | undefined]
  const scale = fracPart.length
  const numDollars = BigInt(intPart + fracPart)
  const denScale = BigInt('10') ** BigInt(scale)
  // cents per unit = dollars per unit * 100
  return { num: numDollars * BigInt('100'), den: denScale }
}

export function buildPriceIndex(book: PriceBook): Map<string, PriceLookup> {
  const index = new Map<string, PriceLookup>()
  for (const entry of book.entries) {
    if (!isCanonicalUnit(entry.unit)) continue
    const rat = dollarsPerUnitToRational(entry.pricePerUnitDollars)
    if (rat === null) continue
    index.set(`${entry.ingredientKey}|${entry.unit}`, {
      unit: entry.unit,
      centsPerUnitNum: rat.num,
      centsPerUnitDen: rat.den,
    })
  }
  return index
}

function parseFraction(fraction: string): { num: bigint; den: bigint } | null {
  const m = /^(-?\d+)\/(\d+)$/.exec(fraction)
  if (m === null) return null
  const num = BigInt(m[1])
  const den = BigInt(m[2])
  if (den === BigInt('0')) return null
  return { num, den }
}

// Price an EXACT shortage quantity. `exactResidual` is the unmet demand as a
// fraction string in the family base unit (what the allocation module carries),
// so pricing uses the exact residual rather than the three-decimal-floored
// missingQuantity. `missingQuantity`/`requirementUnit` remain the fallback when
// no exact residual is available (e.g. whole-unit consumption valuation).
// Returns null (never zero) when no compatible price exists, so an unpriced
// purchase can never look free. Fractional purchases are assumed possible; cost
// rounds conservatively UP to whole cents.
export function priceShortage(
  index: Map<string, PriceLookup>,
  ingredientKey: string,
  missingQuantity: number,
  requirementUnit: string,
  exactResidualBase?: string,
): bigint | null {
  if (!isCanonicalUnit(requirementUnit)) return null
  const reqUnit = requirementUnit as Unit

  // Quantity to price, in the requirement unit, as an exact fraction.
  let qtyNum: bigint
  let qtyDen: bigint
  if (exactResidualBase !== undefined) {
    const residual = parseFraction(exactResidualBase)
    if (residual === null) return null
    if (residual.num <= BigInt('0')) return BigInt('0')
    // exactResidual is in family base units; convert to the requirement unit.
    const inReqUnit = fromBase(residual, reqUnit)
    if (inReqUnit === null) return null
    qtyNum = inReqUnit.num
    qtyDen = inReqUnit.den
  } else {
    const missingMilli = milliFromNumber(missingQuantity)
    if (missingMilli === null || missingMilli <= BigInt('0')) return BigInt('0')
    qtyNum = missingMilli
    qtyDen = BigInt('1000')
  }

  const direct = index.get(`${ingredientKey}|${reqUnit}`)
  if (direct !== undefined) {
    return ceilCents(direct.centsPerUnitNum, direct.centsPerUnitDen, qtyNum, qtyDen)
  }
  for (const [key, lookup] of index) {
    if (!key.startsWith(`${ingredientKey}|`)) continue
    const f = convertFactor(reqUnit, lookup.unit)
    if (f === null) continue
    return ceilCents(lookup.centsPerUnitNum * f.num, lookup.centsPerUnitDen * f.den, qtyNum, qtyDen)
  }
  return null
}

// Convert an exact fraction in a family's base unit into the given unit by
// dividing by that unit's factor (base-per-unit).
function fromBase(amountBase: { num: bigint; den: bigint }, unit: Unit): { num: bigint; den: bigint } | null {
  const f = factor(unit)
  // amount(unit) = amountBase / factor(unit)
  return { num: amountBase.num * f.d, den: amountBase.den * f.n }
}

function convertFactor(from: Unit, to: Unit): { num: bigint; den: bigint } | null {
  const c = convert({ n: BigInt('1'), d: BigInt('1') }, from, to)
  if (c === null) return null
  return { num: c.n, den: c.d }
}
