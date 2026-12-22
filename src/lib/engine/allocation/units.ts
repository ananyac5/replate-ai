import { div, mul, rat, type Rat } from './rational.ts'

// Canonical units, verified against the applied migrations: both
// inventory_items and consumption_events constrain unit to exactly this list.
export const CANONICAL_UNITS = [
  'g',
  'kg',
  'oz',
  'lb',
  'ml',
  'l',
  'tsp',
  'tbsp',
  'cup',
  'piece',
  'slice',
  'can',
  'bunch',
] as const

export type Unit = (typeof CANONICAL_UNITS)[number]

export type UnitFamilyBase = 'mass:gram' | 'volume:millilitre' | 'spoon:teaspoon' | `count:${Unit}`

export type UnitFamily = 'mass' | 'volume' | 'spoon' | 'count'

// Spoon-and-cup convention assumed throughout: US customary household measure
// with 1 tbsp = 3 tsp and 1 cup = 48 tsp (16 tbsp). Documented assumption,
// not a conversion backed by density or container calibration.
const FACTOR_NUM: Record<Unit, bigint> = {
  g: BigInt('1'),
  kg: BigInt('1000'),
  oz: BigInt('45359237'),
  lb: BigInt('45359237'),
  ml: BigInt('1'),
  l: BigInt('1000'),
  tsp: BigInt('1'),
  tbsp: BigInt('3'),
  cup: BigInt('48'),
  piece: BigInt('1'),
  slice: BigInt('1'),
  can: BigInt('1'),
  bunch: BigInt('1'),
}

const FACTOR_DEN: Record<Unit, bigint> = {
  g: BigInt('1'),
  kg: BigInt('1'),
  oz: BigInt('1600000'),
  lb: BigInt('100000'),
  ml: BigInt('1'),
  l: BigInt('1'),
  tsp: BigInt('1'),
  tbsp: BigInt('1'),
  cup: BigInt('1'),
  piece: BigInt('1'),
  slice: BigInt('1'),
  can: BigInt('1'),
  bunch: BigInt('1'),
}

export function isCanonicalUnit(value: unknown): value is Unit {
  return typeof value === 'string' && (CANONICAL_UNITS as readonly string[]).includes(value)
}

export function unitFamily(unit: Unit): UnitFamily {
  if (unit === 'g' || unit === 'kg' || unit === 'oz' || unit === 'lb') return 'mass'
  if (unit === 'ml' || unit === 'l') return 'volume'
  if (unit === 'tsp' || unit === 'tbsp' || unit === 'cup') return 'spoon'
  return 'count'
}

// Count units are incompatible singletons: each piece/slice/can/bunch family
// contains only itself, so cross-unit conversion is refused by design.
export function familyKey(unit: Unit): UnitFamilyBase {
  const family = unitFamily(unit)
  if (family === 'count') return `count:${unit}` as UnitFamilyBase
  if (family === 'mass') return 'mass:gram'
  if (family === 'volume') return 'volume:millilitre'
  return 'spoon:teaspoon'
}

export function factor(unit: Unit): Rat {
  return rat(FACTOR_NUM[unit], FACTOR_DEN[unit])
}

export function areCompatible(a: Unit, b: Unit): boolean {
  return familyKey(a) === familyKey(b)
}

export function toFamilyBase(amount: Rat, unit: Unit): Rat {
  return mul(amount, factor(unit))
}

export function fromFamilyBase(amountBase: Rat, unit: Unit): Rat {
  return div(amountBase, factor(unit))
}

export function convert(amount: Rat, from: Unit, to: Unit): Rat | null {
  if (!areCompatible(from, to)) return null
  return fromFamilyBase(toFamilyBase(amount, from), to)
}
