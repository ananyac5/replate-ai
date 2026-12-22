// Exact rational arithmetic over BigInt. Constructors are used instead of BigInt
// literals so the module compiles under the project's ES2017 target unchanged.

export interface Rat {
  n: bigint
  d: bigint
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < BigInt('0') ? -a : a
  let y = b < BigInt('0') ? -b : b
  while (y !== BigInt('0')) {
    const t = x % y
    x = y
    y = t
  }
  return x === BigInt('0') ? BigInt('1') : x
}

export function rat(n: bigint, d: bigint = BigInt('1')): Rat {
  if (d === BigInt('0')) throw new TypeError('rational with zero denominator')
  const sign = (n < BigInt('0')) !== (d < BigInt('0')) ? BigInt('-1') : BigInt('1')
  const an = n < BigInt('0') ? -n : n
  const ad = d < BigInt('0') ? -d : d
  const g = gcd(an, ad)
  const nn = sign * (an / g)
  const dd = ad / g
  return { n: dd === BigInt('1') ? nn : nn, d: dd === BigInt('1') ? BigInt('1') : dd }
}

export const ZERO = rat(BigInt('0'))
export const ONE = rat(BigInt('1'))

export function add(a: Rat, b: Rat): Rat {
  return rat(a.n * b.d + b.n * a.d, a.d * b.d)
}

export function sub(a: Rat, b: Rat): Rat {
  return rat(a.n * b.d - b.n * a.d, a.d * b.d)
}

export function mul(a: Rat, b: Rat): Rat {
  return rat(a.n * b.n, a.d * b.d)
}

export function div(a: Rat, b: Rat): Rat {
  if (b.n === BigInt('0')) throw new TypeError('division by zero rational')
  return rat(a.n * b.d, a.d * b.n)
}

export function cmp(a: Rat, b: Rat): number {
  const l = a.n * b.d
  const r = b.n * a.d
  return l === r ? 0 : l < r ? -1 : 1
}

export function min(a: Rat, b: Rat): Rat {
  return cmp(a, b) <= 0 ? a : b
}

export function isZero(a: Rat): boolean {
  return a.n === BigInt('0')
}

export function isPositive(a: Rat): boolean {
  return a.n > BigInt('0')
}

// Exact milli-unit integer of a validated decimal quantity (≤ 3 decimals).
export function milliFromNumber(value: number): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const s = String(value)
  if (!/^-?\d+(\.\d{1,3})?$/.test(s)) return null
  const negative = s.startsWith('-')
  const body = negative ? s.slice(1) : s
  const [intPart, fracPart = ''] = body.split('.') as [string, string | undefined]
  const frac = (fracPart + '000').slice(0, 3)
  const m = BigInt(intPart + frac)
  return negative ? -m : m
}

export function ratFromMilli(m: bigint): Rat {
  return rat(m, BigInt('1000'))
}

export function floorMilli(a: Rat): bigint {
  const scaled = rat(a.n * BigInt('1000'), a.d)
  const neg = scaled.n < BigInt('0')
  const abs = neg ? -scaled.n : scaled.n
  let q = abs / scaled.d
  if (neg) {
    // Flooring a negative rational moves away from zero.
    if (abs % scaled.d !== BigInt('0')) q += BigInt('1')
    return -q
  }
  return q
}

export function ceilMilli(a: Rat): bigint {
  const negated = rat(-a.n, a.d)
  return -floorMilli(negated)
}

export function milliToNumber(m: bigint): number {
  return Number(m) / 1000
}

export function ratToFractionString(a: Rat): string {
  return `${a.n.toString()}/${a.d.toString()}`
}
