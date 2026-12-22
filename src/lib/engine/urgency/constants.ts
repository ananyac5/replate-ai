// Expiration urgency constants — UNCALIBIBRATED ENGINEERING HEURISTICS.
// These tables are planning heuristics, not laboratory shelf-life data, and they
// are the intended calibration point once measured consumption outcomes exist.
// Storage and perishability each influence the model in two deliberate places:
// the estimated shelf life S (storage base days × perishability multiplier) and
// the weighted storage-risk modifier. Treat every constant and weight as a tunable
// default, never as a food-safety guarantee.

export const URGENCY_WEIGHTS = {
  timeToExpiry: 0.6,
  perishability: 0.2,
  storageRisk: 0.2,
} as const

export const STORAGE_BASE_DAYS = {
  pantry: 14,
  refrigerator: 7,
  freezer: 180,
} as const

// Indexed by perishability hint 0..3 (0 = long-lived, 3 = highly perishable).
export const PERISHABILITY_MULTIPLIER = [2.0, 1.0, 0.6, 0.35] as const

export const STORAGE_RISK = {
  pantry: 1.0,
  refrigerator: 0.7,
  freezer: 0.35,
} as const

// Neutral informational time component used only when no expiry information
// exists at all; the original component weights are retained.
export const NEUTRAL_TIME_COMPONENT = 50

export const MIN_SHELF_LIFE_DAYS = 1
