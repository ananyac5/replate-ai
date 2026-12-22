// Conservative ingredient-name handling: normalization plus curated plural and
// alias tables only. No fuzzy, substring, token, or category inference, so an
// unsafe substitution (chili flakes for chili powder) can never match.

const PLURAL_MAP: Readonly<Record<string, string>> = {
  eggs: 'egg',
  tomatoes: 'tomato',
  potatoes: 'potato',
  carrots: 'carrot',
  onions: 'onion',
  peppers: 'pepper',
  apples: 'apple',
  bananas: 'banana',
  lemons: 'lemon',
  limes: 'lime',
  leaves: 'leaf',
}

const ALIAS_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['aubergine', 'eggplant'],
  ['courgette', 'zucchini'],
  ['garbanzo bean', 'chickpea'],
  ['bell pepper', 'sweet pepper'],
]

const ALIAS_CANONICAL: Readonly<Record<string, string>> = (() => {
  const out: Record<string, string> = {}
  for (const [a, b] of ALIAS_PAIRS) {
    out[a] = b
    out[b] = b
  }
  return out
})()

export function normalizeIngredientName(raw: string): string {
  return raw
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[.,;!:]+$/, '')
}

export function resolveIngredientKey(raw: string): string {
  const normalized = normalizeIngredientName(raw)
  const folded = PLURAL_MAP[normalized] ?? normalized
  return ALIAS_CANONICAL[folded] ?? folded
}
