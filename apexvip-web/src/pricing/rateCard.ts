/**
 * The operator rate card (Firestore settings/pricing): one set of defaults and
 * one rule for what counts as a usable price, shared by the admin Pricing
 * screen and the client's quotes. What the admin sees in a box is exactly
 * what the client charges.
 *
 * A saved value is used when it is a finite number above zero. Zero is also
 * allowed for the optional extras (flag-fall, evening supplement, weekend
 * surcharge, congestion charge), where it means "none". Anything else
 * (missing, blank, negative, or a zero price) falls back to the default.
 */

export const RATE_CARD_DEFAULTS = {
  airport_s: 185, airport_v: 225,
  heathrow_s: 185, heathrow_v: 225,
  gatwick_s: 195, gatwick_v: 235,
  stansted_s: 195, stansted_v: 235,
  luton_s: 185, luton_v: 225,
  city_s: 125, city_v: 155,
  hourly_s_rate: 65, hourly_v_rate: 75,
  day_s: 450, day_v: 550,
  evening_supplement: 50, peak_surcharge_pct: 15,
  membership: 199,
  // Point-to-point engine (~10% below Blacklane).
  base_s: 10, base_v: 13,
  per_km_s: 2.2, per_km_v: 2.75,
  per_min_s: 0.32, per_min_v: 0.4,
  min_fare_s: 38, min_fare_v: 50,
  // London Congestion Charge passed through to the guest (TfL: £18 from Jan 2026).
  cc_charge: 18,
} as const;

export type RateCardKey = keyof typeof RATE_CARD_DEFAULTS;
export type RateCard = Record<RateCardKey, number>;

export const RATE_CARD_KEYS = Object.keys(RATE_CARD_DEFAULTS) as RateCardKey[];

/** Extras where 0 means "none" rather than "not set". */
export const ZERO_ALLOWED: ReadonlyArray<RateCardKey> = [
  'base_s', 'base_v', 'evening_supplement', 'peak_surcharge_pct', 'cc_charge',
];

function usable(key: RateCardKey, raw: unknown): number | null {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0 && !ZERO_ALLOWED.includes(key)) return null;
  return n;
}

/**
 * The prices in force: each saved value when usable, the default otherwise.
 * Other keys in the saved document are kept as they are.
 */
export function effectiveRateCard(saved: Record<string, unknown> | null | undefined): RateCard & Record<string, unknown> {
  const out: Record<string, unknown> = { ...(saved || {}) };
  for (const k of RATE_CARD_KEYS) out[k] = usable(k, saved?.[k]) ?? RATE_CARD_DEFAULTS[k];
  return out as RateCard & Record<string, unknown>;
}

/** Rate-card keys whose entered value can't be saved (blank, not a number, negative, or a zero price). */
export function rateCardProblems(values: Record<string, unknown>): RateCardKey[] {
  return RATE_CARD_KEYS.filter((k) => k in values && usable(k, values[k]) === null);
}
