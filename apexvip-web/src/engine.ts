/**
 * ApexEngine — the pure, framework-free logic shared between the TypeScript build
 * and the single-file HTML apps.
 *
 * Built (via `npm run build:engine`) into a committed IIFE at the repo root,
 * `apexvip-engine.js`, which exposes everything here on `window.ApexEngine`. The
 * HTML apps load that script and call into it instead of carrying their own
 * copies — so the concierge parser, fare math and payout aggregation have ONE
 * implementation, the one covered by this package's tests.
 *
 * Only pure functions belong here: no Firebase, no DOM. The typed callable
 * orchestration (resolveConcierge, runCheckout, …) stays in the build for code
 * that consumes the typed client.
 */

export { parseIntentLocal } from './concierge/intent.ts';
export { quoteFare, PROMO_RATE } from './payments/pricing.ts';
export { aggregateOwedBalances, formatSettlement } from './payouts/ledger.ts';
export { normalizeReferralCode, demoReferralCode, referralErrorMessage } from './referrals/referrals.ts';
export { isValidRating, clampComment } from './trips/rating.ts';
export { prepareChauffeurMessage } from './trips/chat.ts';
export { normalizeFlightNumber, isValidFlightNumber, demoFlightStatus } from './trips/flight.ts';
export { reviewYear, tripYearMonth, yearInReview } from './trips/yearReview.ts';
export { CABIN_PREF_OPTIONS, cleanCabinPrefs, cabinBrief } from './trips/cabinPrefs.ts';
// One implementation with the server's emailStatement (functions/src/statement.ts).
export { buildStatement, statementCsv, statementMonths, statementLine, statementText, cleanCostCode, monthLabel, dayLabel, STATEMENT_CONTACT } from '../../functions/src/statement.ts';
export {
  isValidFix, straightLineEta, roadEta, needsReroute, currentEta, isArriving,
  etaLabel, distanceLabel, locationFreshness,
} from './trips/eta.ts';
export { membershipState, keepPercent, trialEndDate, normalizeCommissionPct } from './membership/membership.ts';
export { escapeHtml } from './security/escape.ts';
export { buildBookingPayload, SERVICE_LABELS } from './payments/booking.ts';
export { summarizeEarnings, dailyEarnings, owedBalance } from './driver/earnings.ts';
export { errorMessage, errorFingerprint, formatErrorReport, shouldReport } from './telemetry/errors.ts';
export {
  DEFAULT_TIER_EARN_PCT, DEFAULT_DRIVER_EARN_PCT, TIER_THRESHOLDS,
  coinEarnRates, earnPctForBalance,
  clientCoinsEarned, driverCoinsEarned, round2,
  apexTier, apexTierColor, tierProgress,
  applyCoinRedemption, appendCoinTx, coinSupply,
} from './coin/coin.ts';
export { buildConciergeContext, firstName } from './concierge/context.ts';
// Proprietary ApexVIP algorithms — © 2026 ApexVIP. All rights reserved.
export { matchScore, rankDrivers, vehicleFit, haversineKm } from './dispatch/match.ts';
export { buildPulse, heatAt, nextPeak, goOnlineAdvice, hourOfWeek } from './demand/pulse.ts';
export { yieldMultiplier, YIELD_CAP, YIELD_FLOOR, YIELD_STEP } from './pricing/yield.ts';
export {
  RATE_CARD_DEFAULTS, RATE_CARD_KEYS, ZERO_ALLOWED, RATE_CARD_MAX, effectiveRateCard, rateCardProblems, cappedSurge,
} from './pricing/rateCard.ts';
export {
  AIRPORT_NAMES, CENTRAL_LONDON, FIXED_AIRPORT_RADIUS_KM, airportFor, fixedAirportFor, fixedAirportRate,
} from './pricing/airports.ts';
export {
  CONGESTION_ZONE, inCongestionZone, routeEntersCongestionZone, congestionHours, congestionCharge,
} from './pricing/congestion.ts';
