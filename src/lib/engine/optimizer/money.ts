// Money convention (consistent across the optimizer):
//   - INTERNAL arithmetic is exact INTEGER CENTS as bigint.
//   - PUBLIC result fields are DECIMAL DOLLAR strings, suffixed `...DollarsString`
//     (e.g. "20.00"), produced by centsToString. No public field is named
//     "...cents" while holding dollars, and no float multiply is ever used.
// Dollar inputs are parsed by string so numeric(10,2) values convert losslessly.

export function dollarsToCents(value: number): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const s = String(value)
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const [intPart, fracPart = ''] = s.split('.') as [string, string | undefined]
  const cents = (fracPart + '00').slice(0, 2)
  return BigInt(intPart) * BigInt('100') + BigInt(cents)
}

export function centsToString(cents: bigint): string {
  const neg = cents < BigInt('0')
  const abs = neg ? -cents : cents
  const dollars = abs / BigInt('100')
  const rem = abs % BigInt('100')
  const remStr = rem < BigInt('10') ? `0${rem.toString()}` : rem.toString()
  return `${neg ? '-' : ''}${dollars.toString()}.${remStr}`
}

// Multiply an integer-cents unit price by a rational quantity (num/den of the
// priced unit) and round the cost conservatively UP to whole cents, so a
// purchase estimate never understates what the shopper must spend.
export function ceilCents(centsPerUnitNum: bigint, centsPerUnitDen: bigint, qtyNum: bigint, qtyDen: bigint): bigint {
  const num = centsPerUnitNum * qtyNum
  const den = centsPerUnitDen * qtyDen
  if (den === BigInt('0')) throw new TypeError('zero denominator in cost')
  const q = num / den
  return num % den === BigInt('0') ? q : q + BigInt('1')
}
