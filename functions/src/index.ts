/**
 * ApexVIP Cloud Functions — getHotelRates and the rest of the ApexVIP backend.
 *
 * Live hotel pricing for the client app (`apexvip-client.html`). The browser must
 * never hold the Amadeus secret, so the client calls this callable function, which
 * proxies Amadeus server-side and returns a quote in the exact shape the client's
 * `fetchHotelRate()` expects. If this function is absent or errors, the client
 * silently falls back to its local estimate — so a partial deploy never breaks the UI.
 *
 * Firebase Functions v2 (2nd gen). Node 20 provides a global `fetch`.
 *
 * TypeScript: source lives in `src/`, builds to `lib/index.js` (esbuild). The
 * Firestore document shapes are in `./types.ts`; cast a snapshot's `.data()` to
 * one of them at the read boundary. Behaviour is identical to the prior index.js —
 * this port only adds types.
 */

import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { onDocumentWritten, onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import * as logger from 'firebase-functions/logger';
import * as https from 'node:https';
import { createHash, randomBytes } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import * as admin from 'firebase-admin';

import { STRIPE_SECRET_KEY, stripeClient } from './stripe.js';
import type Stripe from 'stripe';
// Velvet — the subscription VIP concierge (concierge/): Stripe Billing
// checkout + portal + webhook. Deployed alongside the ApexVIP functions.
export { createVelvetCheckout, createVelvetPortal, velvetStripeWebhook } from './velvet.js';
// ApexCoin on-chain bridge (apexchain/ApexCoin.sol): withdraw APEX as a real
// ERC-20, deposit it back. See ./chain.ts.
export { linkChainWallet, withdrawCoinsOnchain, depositCoinsOnchain } from './chain.js';
// Vault Online — the digital bank (vault/): server-authoritative ledgers in
// vaultBanks/{uid}, atomic P2P transfers, confirmation of payee.
export { vaultOpen, vaultExec, vaultLookup, vaultSend, vaultPayIn } from './vault.js';
// Atlas Pro fulfilment (atlas/): Stripe checkout webhook that mints an
// offline-verifiable unlock code and emails it to the buyer. See ./atlas.ts.
export { atlasProWebhook, atlasClipPublish } from './atlas.js';
import { SENDGRID_API_KEY } from './email.js';
import { redeemBookingVoucher, releaseBookingVoucher } from './vouchers.js';
import { buildStatement, statementCsv, statementLine, statementText, monthLabel, type StatementBooking } from './statement.js';
// Voucher codes the ops team gives out: checked by the client, counted and
// verified when the booking is made. See ./vouchers.ts.
export { checkVoucher } from './vouchers.js';

import {
  round5, isoPlusDays, computeFareBounds, driverEarning, dispatchPay,
  bookingEvent, bookingMessage, daysUntil, shouldRemind, flightHHMM,
  bookingNeedsDriver, openJobCloseReason,
  normalizeCommissionPct, clientCoinsEarned, driverCoinsEarned,
  clampCoinRedemption, round2, coinEarnRates, apexTierForBalance,
  bonusMonthKey, monthlyBonusForBalance, qualifiesForRatingBonus, milestoneBonusAt,
  DRIVER_RATING_BONUS,
  pickupAt, stripeCheckoutMode, expectedCashMinor, trustedPickupAt,
  cancellationOutcome, lateCancelFeeMinor, STRIPE_AUTH_AHEAD_HOURS,
  type CoinEarnRates, type CoinRateSettings,
  secretValue,
  toMinor, autoPayoutsOn, connectAccountState, liveAccountId, planSettlement,
  cleanDriverInvite,
  jobAlertRecipients, jobAlertMessage, type AlertDriver, type AlertJob,
  inQuietHours, localMinutes, marketTimeZone,
  REPEAT_MAX_FAILURES, isRepeatFreq, nextRepeatDate, upcomingRepeatDate, repeatDue, repeatRef,
  repeatSourceProblem, repeatBookingPayload, repeatWhen,
  cleanCabinPrefs,
  GIFT_METADATA_KIND, GIFT_MIN_GBP, GIFT_MAX_GBP, giftAmount, giftCode, giftExpiry, giftIntentProblem, londonToday,
} from './logic.js';

/**
 * Business model (settings/business): 'commission' (default — platform keeps a
 * fixed 20% of each fare) or 'subscription' (clients + drivers pay a monthly
 * fee; the admin sets the per-trip commission, which can be 0). Cached briefly
 * per warm instance so booking-triggered functions don't re-read every event.
 */
let _bizCache: { commissionPct: number; at: number } | null = null;
async function platformCommissionPct(): Promise<number> {
  if (_bizCache && Date.now() - _bizCache.at < 60_000) return _bizCache.commissionPct;
  let pct = 20;
  try {
    const doc = await admin.firestore().doc('settings/business').get();
    const d = doc.exists ? (doc.data() as { model?: string; commissionPct?: number }) : {};
    pct = d.model === 'subscription' ? normalizeCommissionPct(d.commissionPct) : 20;
  } catch { /* default to the commission model's 20% */ }
  _bizCache = { commissionPct: pct, at: Date.now() };
  return pct;
}

// ApexCoin earn rates (settings/coins, admin-tunable, tiered for clients) —
// cached briefly per warm instance like the business settings above.
let _coinRateCache: { rates: CoinEarnRates; at: number } | null = null;
async function platformCoinRates(): Promise<CoinEarnRates> {
  if (_coinRateCache && Date.now() - _coinRateCache.at < 60_000) return _coinRateCache.rates;
  let s: CoinRateSettings | null = null;
  try {
    const doc = await admin.firestore().doc('settings/coins').get();
    if (doc.exists) s = doc.data() as CoinRateSettings;
  } catch { /* defaults below */ }
  const rates = coinEarnRates(s);
  _coinRateCache = { rates, at: Date.now() };
  return rates;
}

import type {
  Booking,
  CoinLedgerEntry,
  Driver,
  DriverPayout,
  GetHotelRatesInput,
  ParseBookingInput,
  ParseWhatsAppInput,
  Pricing,
  ProcessSquarePaymentInput,
  RefundSquarePaymentInput,
  User,
  Vehicle,
} from './types.js';

/** Normalize an unknown thrown value to a message string for logging. */
function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Anthropic client, memoized per warm instance (keyed by the resolved secret).
// Powers parseBookingIntent (ApexAI concierge).
let _anthropic: Anthropic | null = null;
let _anthropicKey: string | null = null;
function anthropicClient(apiKey: string): Anthropic {
  if (!_anthropic || _anthropicKey !== apiKey) {
    _anthropic = new Anthropic({ apiKey });
    _anthropicKey = apiKey;
  }
  return _anthropic;
}

// Secrets — set once with: firebase functions:secrets:set AMADEUS_CLIENT_ID
const AMADEUS_CLIENT_ID = defineSecret('AMADEUS_CLIENT_ID');
const AMADEUS_CLIENT_SECRET = defineSecret('AMADEUS_CLIENT_SECRET');

// Square — set with: firebase functions:secrets:set SQUARE_ACCESS_TOKEN
const SQUARE_ACCESS_TOKEN = defineSecret('SQUARE_ACCESS_TOKEN');

// Lingua (language app) — set with: firebase functions:secrets:set ANTHROPIC_API_KEY
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');

// Stripe Connect — driver payouts. The secret + lazy client are shared with the
// Velvet membership billing and live in ./stripe.ts (a secret param may only be
// defined once per name).
// Where Stripe returns the driver after onboarding (their app).
const PAYOUT_RETURN_URL = process.env.PAYOUT_RETURN_URL || 'https://apexvip.uk/apexvip-driver.html';
async function isAdminUid(uid: string): Promise<boolean> {
  try { const u = await admin.firestore().doc(`users/${uid}`).get(); return u.exists && (u.data() as User | undefined)?.role === 'admin'; }
  catch (_) { return false; }
}

// Test by default (free, limited inventory). For production set AMADEUS_HOST to
// https://api.amadeus.com via a functions/.env file or --set-env-vars.
const AMADEUS_HOST = process.env.AMADEUS_HOST || 'https://test.api.amadeus.com';

// In-memory OAuth2 token cache (per warm instance)
let _token: { value: string; expiresAt: number } | null = null;

async function getToken(clientId: string, clientSecret: string): Promise<string> {
  if (_token && _token.expiresAt > Date.now() + 60_000) return _token.value;
  const res = await fetch(`${AMADEUS_HOST}/v1/security/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!res.ok) throw new Error(`Amadeus auth failed: ${res.status}`);
  const data = await res.json() as { access_token: string; expires_in?: number };
  _token = {
    value: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 1799) * 1000,
  };
  return _token.value;
}

export const getHotelRates = onCall(
  { secrets: [AMADEUS_CLIENT_ID, AMADEUS_CLIENT_SECRET], region: 'us-central1' },
  async (request: CallableRequest<GetHotelRatesInput>) => {
    const { name, lat, lng, checkIn, nights = 1, guests = 2, currency = 'GBP' } =
      request.data || {};

    if (lat == null || lng == null || !checkIn) {
      throw new HttpsError('invalid-argument', 'lat, lng and checkIn are required');
    }
    // Guest-reachable + paid upstream (Amadeus) — throttle per caller.
    await enforceRateLimit(request, 'hotels', request.auth ? 60 : 20);

    const nightCount = Math.max(1, Math.min(14, Number(nights) || 1));
    const adults = Math.max(1, Math.min(9, Number(guests) || 2));
    const checkOut = isoPlusDays(checkIn, nightCount);

    let token: string;
    try {
      token = await getToken(secretValue(AMADEUS_CLIENT_ID), secretValue(AMADEUS_CLIENT_SECRET));
    } catch (err) {
      logger.error('Amadeus auth error', err);
      throw new HttpsError('unavailable', 'Hotel rate provider is unavailable');
    }
    const auth = { Authorization: `Bearer ${token}` };

    // 1) Resolve the nearest Amadeus hotelId(s) by geocode.
    const geoUrl =
      `${AMADEUS_HOST}/v1/reference-data/locations/hotels/by-geocode` +
      `?latitude=${lat}&longitude=${lng}&radius=1&radiusUnit=KM&hotelSource=ALL`;
    let hotelIds: string[] = [];
    try {
      const geoRes = await fetch(geoUrl, { headers: auth });
      if (geoRes.ok) {
        const geo = await geoRes.json() as { data?: Array<{ hotelId?: string }> };
        hotelIds = (geo.data || []).slice(0, 8).map((h) => h.hotelId).filter(Boolean) as string[];
      } else {
        logger.warn(`geocode ${geoRes.status} for ${name}`);
      }
    } catch (err) {
      logger.error('geocode error', err);
    }
    if (!hotelIds.length) return { name, currency, checkIn, available: false };

    // 2) Live offers for the stay.
    const offUrl =
      `${AMADEUS_HOST}/v3/shopping/hotel-offers` +
      `?hotelIds=${hotelIds.join(',')}` +
      `&checkInDate=${checkIn}&checkOutDate=${checkOut}` +
      `&adults=${adults}&roomQuantity=1&currency=${currency}&bestRateOnly=true`;

    let offers: number[] = [];
    try {
      const offRes = await fetch(offUrl, { headers: auth });
      if (offRes.ok) {
        const off = await offRes.json() as { data?: Array<{ offers?: Array<{ price?: { total?: string } }> }> };
        for (const entry of off.data || []) {
          for (const o of entry.offers || []) {
            const total = parseFloat((o.price && o.price.total) as string);
            if (!Number.isNaN(total)) offers.push(total);
          }
        }
      } else {
        // 4xx here usually means no availability for these dates/occupancy.
        logger.info(`no offers (${offRes.status}) for ${name} ${checkIn}`);
      }
    } catch (err) {
      logger.error('hotel-offers error', err);
    }

    if (!offers.length) return { name, currency, checkIn, available: false };

    // price.total is the whole-stay total per offer → derive nightly.
    const lowestTotal = Math.min(...offers);
    return {
      nightly: round5(lowestTotal / nightCount),
      from: round5(lowestTotal / nightCount),
      total: round5(lowestTotal),
      nights: nightCount,
      guests: adults,
      currency,
      checkIn,
      available: true,
    };
  }
);

// ── Payments (Square) ───────────────────────────────────────────────────────
// The browser tokenizes the card and runs SCA (verifyBuyer); these functions
// hold the Square access token and perform the charge server-side. We talk to
// Square's REST API directly via global fetch (no extra dependency).
//
// Model: PRE-AUTH on booking (autocomplete:false) → CAPTURE on trip completion →
// REFUND per the cancellation policy. Amounts are recomputed/validated here —
// never trust the client's amount in production.

const SQUARE_HOST = process.env.SQUARE_ENV === 'production'
  ? 'https://connect.squareup.com'
  : 'https://connect.squareupsandbox.com';
const SQUARE_LOCATION_ID = process.env.SQUARE_LOCATION_ID || '';
const SQUARE_API_VERSION = '2024-10-17';

// firebase-admin — initialized once at module load so every function (payments,
// notifications, dispatch) can reach Firestore/Auth. Guarded against double-init.
if (!admin.apps.length) admin.initializeApp();

// A Square REST error carries the HTTP status + structured error list.
interface SquareErrorDetail { detail?: string; code?: string }
class SquareError extends Error {
  squareStatus?: number;
  squareErrors?: SquareErrorDetail[];
}

// Plausible-fare bounds derived from settings/pricing. We can't always recompute
// the exact fare here (point-to-point fares depend on live route data the client
// holds), so we read the operator's pricing and reject any charge that falls
// outside a sane floor/ceiling — defeating amount tampering and runaway charges.
async function fareBounds(): Promise<{ floor: number; ceiling: number }> {
  let p: Pricing = {};
  try {
    const snap = await admin.firestore().doc('settings/pricing').get();
    if (snap.exists) p = (snap.data() as Pricing) || {};
  } catch (_) { /* settings unreadable → fall back to defaults below */ }
  return computeFareBounds(p);
}

// Confirm the caller owns (or is staff for) the booking tied to a Square payment.
// Used by capture/refund, which act on money already authorized against a booking.
async function assertPaymentOwnership(uid: string, paymentId: string): Promise<void> {
  const db = admin.firestore();
  // Admins may capture/refund any booking.
  let role: unknown;
  try {
    const u = await db.doc(`users/${uid}`).get();
    role = u.exists && (u.data() as User | undefined)?.role;
    if (role === 'admin') return;
  } catch (_) { /* fall through to ownership check */ }
  const q = await db.collection('bookings').where('squarePaymentId', '==', paymentId).limit(1).get();
  if (q.empty) throw new HttpsError('not-found', 'No booking matches this payment');
  const b = q.docs[0].data() as Booking;
  // The owning client, or the booking's OWN assigned driver (not any driver).
  if (b.clientId === uid) return;
  if (role === 'driver' && b.driverId && b.driverId === uid) return;
  throw new HttpsError('permission-denied', 'You do not own this payment');
}

async function squareFetch(path: string, body: unknown, token: string): Promise<any> {
  const res = await fetch(`${SQUARE_HOST}/v2${path}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Square-Version': SQUARE_API_VERSION,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as { errors?: SquareErrorDetail[] } & Record<string, any>;
  if (!res.ok) {
    const msg = (data.errors && data.errors.map((e) => e.detail || e.code).join('; ')) || `Square ${res.status}`;
    const err = new SquareError(msg); err.squareStatus = res.status; err.squareErrors = data.errors; throw err;
  }
  return data;
}

// GET a Square resource (e.g. a payment) — squareFetch is POST-only.
async function squareGet(path: string, token: string): Promise<any> {
  const res = await fetch(`${SQUARE_HOST}/v2${path}`, {
    headers: { 'Authorization': `Bearer ${token}`, 'Square-Version': SQUARE_API_VERSION },
  });
  const data = await res.json().catch(() => ({})) as { errors?: SquareErrorDetail[] } & Record<string, any>;
  if (!res.ok) {
    const msg = (data.errors && data.errors.map((e) => e.detail || e.code).join('; ')) || `Square ${res.status}`;
    const err = new SquareError(msg); err.squareStatus = res.status; err.squareErrors = data.errors; throw err;
  }
  return data;
}

function toMinorUnits(amount: unknown): number {
  const n = Math.round(Number(amount) * 100);
  if (!Number.isFinite(n) || n <= 0) throw new HttpsError('invalid-argument', 'Invalid amount');
  return n;
}

// Authorize (pre-auth) a payment. Capture later with captureSquarePayment.
export const processSquarePayment = onCall(
  { secrets: [SQUARE_ACCESS_TOKEN], region: 'us-central1' },
  async (request: CallableRequest<ProcessSquarePaymentInput>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to pay');
    const d = request.data || {};
    if (!d.sourceId || !d.idempotencyKey) {
      throw new HttpsError('invalid-argument', 'sourceId and idempotencyKey are required');
    }
    // SECURITY: never trust the client amount blindly. We validate it against the
    // operator's pricing (settings/pricing) and reject anything outside a sane
    // floor/ceiling, defeating both undercharge tampering and runaway charges.
    const amount = toMinorUnits(d.amount);
    const { floor, ceiling } = await fareBounds();
    const gbp = amount / 100;
    if (gbp < floor || gbp > ceiling) {
      logger.warn('processSquarePayment rejected amount', { uid: request.auth.uid, gbp, floor, ceiling });
      throw new HttpsError('invalid-argument', 'Amount outside the permitted fare range');
    }
    const body = {
      source_id: d.sourceId,
      idempotency_key: String(d.idempotencyKey),
      amount_money: { amount, currency: d.currency || 'GBP' },
      autocomplete: false, // pre-auth; capture on trip completion
      reference_id: d.bookingRef || undefined,
      verification_token: d.verificationToken || undefined,
      location_id: SQUARE_LOCATION_ID || undefined,
    };
    try {
      const out = await squareFetch('/payments', body, secretValue(SQUARE_ACCESS_TOKEN));
      const p = out.payment || {};
      return { paymentId: p.id, status: p.status, receiptUrl: p.receipt_url || null };
    } catch (err) {
      const se = err as SquareError;
      logger.error('processSquarePayment', se.message, se.squareErrors || '');
      throw new HttpsError(se.squareStatus === 402 ? 'failed-precondition' : 'unavailable', se.message);
    }
  }
);

// Capture a previously authorized payment when the trip completes.
export const captureSquarePayment = onCall(
  { secrets: [SQUARE_ACCESS_TOKEN], region: 'us-central1' },
  async (request: CallableRequest<{ paymentId?: string }>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    const paymentId = request.data && request.data.paymentId;
    if (!paymentId) throw new HttpsError('invalid-argument', 'paymentId is required');
    await assertPaymentOwnership(request.auth.uid, paymentId);
    try {
      const out = await squareFetch(`/payments/${encodeURIComponent(paymentId)}/complete`, {}, secretValue(SQUARE_ACCESS_TOKEN));
      return { paymentId, status: (out.payment && out.payment.status) || 'COMPLETED' };
    } catch (err) {
      logger.error('captureSquarePayment', errMessage(err));
      throw new HttpsError('unavailable', errMessage(err));
    }
  }
);

// Refund a captured payment (full or partial) per the cancellation policy.
// ADMIN ONLY: refunds move money out of the business. A client must never be
// able to self-refund a captured fare (ride taken → refund → free ride), so
// ownership alone is not sufficient here — staff review the cancellation and
// issue the refund from the admin console.
export const refundSquarePayment = onCall(
  { secrets: [SQUARE_ACCESS_TOKEN], region: 'us-central1' },
  async (request: CallableRequest<RefundSquarePaymentInput>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    if (!(await isAdminUid(request.auth.uid))) throw new HttpsError('permission-denied', 'Refunds are issued by the operations team');
    const d = request.data || {};
    if (!d.paymentId || !d.idempotencyKey) {
      throw new HttpsError('invalid-argument', 'paymentId and idempotencyKey are required');
    }
    const body = {
      idempotency_key: String(d.idempotencyKey),
      payment_id: d.paymentId,
      amount_money: { amount: toMinorUnits(d.amount), currency: d.currency || 'GBP' },
      reason: d.reason || 'Cancellation',
    };
    try {
      const out = await squareFetch('/refunds', body, secretValue(SQUARE_ACCESS_TOKEN));
      const r = out.refund || {};
      return { refundId: r.id, status: r.status };
    } catch (err) {
      logger.error('refundSquarePayment', errMessage(err));
      throw new HttpsError('unavailable', errMessage(err));
    }
  }
);

// ── Stripe — booking payments ────────────────────────────────────────────────
// Fares are held on the card when the client books and captured when the
// journey is delivered, in the same Stripe balance the chauffeur payouts draw
// from. A journey too far ahead to hold (holds expire after about a week) saves
// the card instead, and authorizeSavedCards authorizes it nearer the time.
//
// The booking document is written by the client, so nothing on it is trusted
// for money: onBookingCreated verifies the intent at Stripe and writes the
// payment state itself (paymentVerified, the amount, the card, the pickup time
// fixed at checkout), and the rules stop a client setting or changing those.

interface StripeCheckoutInput {
  amount?: number;
  currency?: string;
  bookingRef?: string;
  date?: string;
  time?: string;
  idempotencyKey?: string;
}

interface ManageBookingPaymentInput {
  bookingId?: string;
  action?: string;
  amount?: number;
  idempotencyKey?: string;
}

const STRIPE_BOOKING_METADATA_KIND = 'apexvip_booking';

// Payment states in which a completed journey must not be charged.
const STRIPE_NO_CHARGE = new Set([
  'released', 'not_charged', 'cancel_fee_review', 'cancel_fee_captured',
  'refunded', 'partially_refunded', 'refund_review', 'captured', 'review',
]);

function stripeId(v: unknown): string | null {
  if (typeof v === 'string' && v) return v;
  if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string') return (v as { id: string }).id;
  return null;
}

function stripeKeyMode(): 'live' | 'test' {
  return /^(sk|rk)_live_/.test(secretValue(STRIPE_SECRET_KEY)) ? 'live' : 'test'; // rk_: a restricted key
}

// One Stripe customer per member and key mode, so a saved card can be charged
// later and a test-mode customer never leaks into live mode.
async function stripeCustomerFor(stripe: Stripe, uid: string, email?: string, forceNew = false): Promise<string> {
  const ref = admin.firestore().doc(`users/${uid}`);
  const mode = stripeKeyMode();
  const data = ((await ref.get()).data() || {}) as Record<string, unknown>;
  if (!forceNew && typeof data.stripeCustomerId === 'string' && data.stripeCustomerId && (data.stripeCustomerMode || 'test') === mode) {
    return data.stripeCustomerId;
  }
  const c = await stripe.customers.create(
    { email: email || undefined, metadata: { uid } },
    // Stops two concurrent checkouts creating two customers; a forced
    // replacement (the stored one was deleted) needs a key of its own.
    { idempotencyKey: `apexvip_customer_${mode}_${uid}${forceNew ? `_${Date.now()}` : ''}` },
  );
  await ref.set({ stripeCustomerId: c.id, stripeCustomerMode: mode }, { merge: true });
  return c.id;
}

function isMissingCustomer(err: unknown): boolean {
  const e = err as { code?: string; param?: string };
  return e?.code === 'resource_missing' && e?.param === 'customer';
}

// ApexCoin actually redeemed against a booking, from the ledger (the booking's
// own apexRedeemed is client-written).
async function coinsRedeemedFor(clientId: unknown, ref: unknown): Promise<number> {
  if (!clientId || !ref) return 0;
  const snap = await admin.firestore().doc(`coin_ledger/${coinLedgerId('redeem', String(clientId), String(ref))}`).get();
  return snap.exists ? Math.max(0, Number((snap.data() as { amount?: unknown }).amount) || 0) : 0;
}

// Start a card checkout for a booking: a manual-capture PaymentIntent (hold
// now, capture on completion) or, for journeys too far ahead to hold, a
// SetupIntent that saves the card. The mode is decided here from the pickup
// date, and the date is recorded on the intent so the booking must match it.
export const createStripeCheckout = onCall(
  { secrets: [STRIPE_SECRET_KEY], region: 'us-central1' },
  async (request: CallableRequest<StripeCheckoutInput>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to pay');
    const d = request.data || {};
    const bookingRef = String(d.bookingRef || '').trim();
    const idem = String(d.idempotencyKey || '').trim();
    if (!bookingRef || bookingRef.length > 40 || !idem || idem.length > 100) {
      throw new HttpsError('invalid-argument', 'bookingRef and idempotencyKey are required');
    }
    const currency = String(d.currency || 'GBP').toLowerCase();
    if (currency !== 'gbp') throw new HttpsError('invalid-argument', 'Card fares are taken in GBP');
    // SECURITY: the amount is client-supplied — bound it by the operator's rate
    // card here, and verify it against the booking in onBookingCreated.
    const amount = toMinorUnits(d.amount);
    const { floor, ceiling } = await fareBounds();
    if (amount / 100 < floor || amount / 100 > ceiling) {
      logger.warn('createStripeCheckout rejected amount', { uid: request.auth.uid, gbp: amount / 100, floor, ceiling });
      throw new HttpsError('invalid-argument', 'Amount outside the permitted fare range');
    }
    const date = String(d.date || '');
    const time = String(d.time || '');
    const mode = stripeCheckoutMode(date, time);
    const uid = request.auth.uid;
    const metadata = { uid, bookingRef, kind: STRIPE_BOOKING_METADATA_KIND, amountMinor: String(amount), date, time };
    const stripe = stripeClient();
    if (!stripe) return { mode, mock: true, clientSecret: null, intentId: `mock_${mode}_${bookingRef}` };
    const email = request.auth.token.email as string | undefined;
    const create = async (customer: string) => {
      if (mode === 'setup') {
        const si = await stripe.setupIntents.create(
          { customer, usage: 'off_session', payment_method_types: ['card'], metadata },
          { idempotencyKey: `apexvip_setup_${uid}_${idem}` },
        );
        return { mode, mock: false, clientSecret: si.client_secret, intentId: si.id, livemode: si.livemode };
      }
      const pi = await stripe.paymentIntents.create(
        {
          amount, currency, customer,
          capture_method: 'manual',
          setup_future_usage: 'off_session',
          payment_method_types: ['card'],
          metadata,
          description: `ApexVIP ${bookingRef}`,
        },
        { idempotencyKey: `apexvip_pay_${uid}_${idem}` },
      );
      return { mode, mock: false, clientSecret: pi.client_secret, intentId: pi.id, livemode: pi.livemode };
    };
    try {
      try {
        return await create(await stripeCustomerFor(stripe, uid, email));
      } catch (err) {
        if (!isMissingCustomer(err)) throw err;
        // The stored customer was deleted in Stripe: replace it and retry once.
        return await create(await stripeCustomerFor(stripe, uid, email, true));
      }
    } catch (err) {
      logger.error('createStripeCheckout', errMessage(err));
      throw new HttpsError('unavailable', 'Card payments are unavailable right now');
    }
  }
);

/* ===========================================================================
 * Gift cards
 *
 * createGiftCheckout({ amount, idempotencyKey }) starts an ordinary card
 * payment for a gift (£25–£1,000, captured at once) and records
 * gifts/{intentId} as pending. issueGiftVoucher({ intentId }) checks the
 * payment at Stripe and, once it has succeeded, issues a single-use amount
 * voucher vouchers/GIFT-XXXX-XXXX worth what was paid. issuePendingGifts does
 * the same every hour for gifts whose buyer closed the app straight after
 * paying. A gift is issued once, whichever gets there first.
 * =========================================================================== */
type GiftDoc = {
  buyerId?: string; buyerName?: string; buyerEmail?: string; amount?: number;
  status?: 'pending' | 'issued' | 'failed'; code?: string; expires?: string;
};

export const createGiftCheckout = onCall(
  { secrets: [STRIPE_SECRET_KEY], region: 'us-central1' },
  async (request: CallableRequest<{ amount?: unknown; idempotencyKey?: unknown }>) => {
    if (!request.auth || request.auth.token.firebase?.sign_in_provider === 'anonymous') {
      throw new HttpsError('unauthenticated', 'Sign in to buy a gift');
    }
    const d = request.data || {};
    const amount = giftAmount(d.amount);
    const idem = String(d.idempotencyKey || '').trim();
    if (!amount) throw new HttpsError('invalid-argument', `Gifts are whole pounds from £${GIFT_MIN_GBP} to £${GIFT_MAX_GBP}`);
    if (!idem || idem.length > 100) throw new HttpsError('invalid-argument', 'idempotencyKey is required');
    const stripe = stripeClient();
    // No card payments, no gift: a code is only ever issued against money received.
    if (!stripe) throw new HttpsError('failed-precondition', 'Card payments are not switched on yet');
    const uid = request.auth.uid;
    const email = request.auth.token.email as string | undefined;
    const amountMinor = amount * 100;
    const create = async (customer: string) => stripe.paymentIntents.create(
      {
        amount: amountMinor, currency: 'gbp', customer,
        payment_method_types: ['card'],
        metadata: { kind: GIFT_METADATA_KIND, uid, amountMinor: String(amountMinor) },
        description: `ApexVIP gift card £${amount}`,
      },
      { idempotencyKey: `apexvip_gift_${uid}_${idem}` },
    );
    let pi: Stripe.PaymentIntent;
    try {
      try {
        pi = await create(await stripeCustomerFor(stripe, uid, email));
      } catch (err) {
        if (!isMissingCustomer(err)) throw err;
        pi = await create(await stripeCustomerFor(stripe, uid, email, true));
      }
    } catch (err) {
      logger.error('createGiftCheckout', errMessage(err));
      throw new HttpsError('unavailable', 'Card payments are unavailable right now');
    }
    const profile = ((await admin.firestore().doc(`users/${uid}`).get()).data() || {}) as { name?: string };
    const ref = admin.firestore().doc(`gifts/${pi.id}`);
    await admin.firestore().runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return; // a retried call: keep what is there
      tx.set(ref, {
        buyerId: uid, buyerName: String(profile.name || '').slice(0, 80), buyerEmail: email || '',
        amount, status: 'pending', intentId: pi.id, livemode: pi.livemode,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
    return { clientSecret: pi.client_secret, intentId: pi.id, livemode: pi.livemode, amount };
  }
);

/** Issue the voucher for a paid gift, once. Returns the gift as it now stands. */
async function issueGift(stripe: Stripe, intentId: string): Promise<{ status: string; code?: string; expires?: string; amount?: number }> {
  const db = admin.firestore();
  const ref = db.doc(`gifts/${intentId}`);
  const first = await ref.get();
  if (!first.exists) return { status: 'missing' };
  const g0 = first.data() as GiftDoc;
  if (g0.status === 'issued') return { status: 'issued', code: g0.code, expires: g0.expires, amount: g0.amount };
  if (g0.status === 'failed') return { status: 'failed', amount: g0.amount };
  const pi = await stripe.paymentIntents.retrieve(intentId);
  const problem = giftIntentProblem(pi as unknown as Parameters<typeof giftIntentProblem>[0], g0);
  if (problem === 'pending') return { status: 'pending', amount: g0.amount };
  if (problem) {
    if (problem === 'mismatch') logger.error('gift payment does not match', { gift: intentId });
    await ref.update({ status: 'failed', failReason: problem, failedAt: admin.firestore.FieldValue.serverTimestamp() });
    return { status: 'failed', amount: g0.amount };
  }
  const expires = giftExpiry(londonToday());
  const out = await db.runTransaction(async (tx) => {
    const g = (await tx.get(ref)).data() as GiftDoc;
    if (g.status === 'issued') return { status: 'issued', code: g.code, expires: g.expires, amount: g.amount, fresh: false };
    let code = '';
    for (let i = 0; i < 6 && !code; i++) {
      const c = giftCode(randomBytes(8));
      if (!(await tx.get(db.doc(`vouchers/${c}`))).exists) code = c;
    }
    if (!code) throw new Error('could not allocate a gift code');
    const amount = Number(g.amount) || 0;
    tx.set(db.doc(`vouchers/${code}`), {
      kind: 'amount', value: amount, maxUses: 1, used: 0, expires, active: true, oncePerClient: true,
      note: `Gift card £${amount}${g.buyerName ? ` from ${g.buyerName}` : ''}`,
      gift: true, giftIntentId: intentId, buyerId: g.buyerId || '',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    tx.update(ref, { status: 'issued', code, expires, issuedAt: admin.firestore.FieldValue.serverTimestamp() });
    return { status: 'issued', code, expires, amount, fresh: true, email: g.buyerEmail || '' };
  });
  if (out.fresh && out.email) {
    const link = `https://apexvip.uk/apexvip-client.html?voucher=${out.code}`;
    await sendEmail(out.email, `Your ApexVIP gift card: ${out.code}`,
      `Thank you for your gift.\n\nGift code: ${out.code}\nValue: £${out.amount}\nUse by: ${out.expires}\n\n` +
      `Send the recipient this link, which applies the code when they book:\n${link}\n\n` +
      `The code can be used once, on one booking. If the journey costs less than £${out.amount}, the difference isn't kept.\n`,
    ).catch((e) => logger.warn('gift email', errMessage(e)));
  }
  return { status: out.status, code: out.code, expires: out.expires, amount: out.amount };
}

export const issueGiftVoucher = onCall(
  { secrets: [STRIPE_SECRET_KEY, SENDGRID_API_KEY], region: 'us-central1' },
  async (request: CallableRequest<{ intentId?: unknown }>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    const intentId = String((request.data || {}).intentId || '');
    if (!/^pi_[A-Za-z0-9_]{6,120}$/.test(intentId)) throw new HttpsError('invalid-argument', 'intentId is required');
    const snap = await admin.firestore().doc(`gifts/${intentId}`).get();
    if (!snap.exists || (snap.data() as GiftDoc).buyerId !== request.auth.uid) throw new HttpsError('not-found', 'No such gift');
    const stripe = stripeClient();
    if (!stripe) throw new HttpsError('failed-precondition', 'Card payments are not switched on yet');
    try {
      return await issueGift(stripe, intentId);
    } catch (err) {
      logger.error('issueGiftVoucher', errMessage(err));
      throw new HttpsError('unavailable', 'Your gift code is being prepared. It will appear under Your gifts shortly.');
    }
  }
);

export const issuePendingGifts = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'Europe/London', secrets: [STRIPE_SECRET_KEY, SENDGRID_API_KEY], region: 'us-central1' },
  async () => {
    const stripe = stripeClient();
    if (!stripe) return;
    const db = admin.firestore();
    const pending = await db.collection('gifts').where('status', '==', 'pending').limit(200).get();
    const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
    let issued = 0, dropped = 0;
    for (const doc of pending.docs) {
      const created = (doc.data().createdAt as admin.firestore.Timestamp | undefined)?.toMillis?.() || 0;
      try {
        const r = await issueGift(stripe, doc.id);
        if (r.status === 'issued') issued++;
        // A checkout opened and never paid: stop looking after 30 days.
        else if (r.status === 'pending' && created && created < cutoff) {
          await doc.ref.update({ status: 'failed', failReason: 'not_paid' }); dropped++;
        }
      } catch (err) {
        logger.warn('issuePendingGifts', doc.id, errMessage(err));
      }
    }
    if (issued || dropped) logger.info('issuePendingGifts', { issued, dropped });
  }
);

// ── Statements and receipts by email ────────────────────────────────────────
// One month's charges for a client (or one booking's receipt), built by the
// same statement.ts the app shows, sent to the email the account signs in
// with, CSV attached. Only ever to that address, never one the caller names:
// the profile's email field is client-writable, the sign-in token is not.
// Reads only; changes nothing but its rate-limit counter.
export const emailStatement = onCall(
  { secrets: [SENDGRID_API_KEY], region: 'us-central1' },
  async (request: CallableRequest<{ month?: unknown; bookingId?: unknown }>) => {
    if (!request.auth || request.auth.token.firebase?.sign_in_provider === 'anonymous') {
      throw new HttpsError('unauthenticated', 'Sign in to get your statement');
    }
    const uid = request.auth.uid;
    const d = request.data || {};
    const bookingId = typeof d.bookingId === 'string' ? d.bookingId.trim() : '';
    const month = typeof d.month === 'string' ? d.month.trim() : '';
    if (bookingId ? bookingId.length > 128 || bookingId.includes('/') : !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new HttpsError('invalid-argument', bookingId ? 'Unknown booking' : 'Choose a month');
    }
    const email = typeof request.auth.token.email === 'string' ? request.auth.token.email.trim() : '';
    if (!email) throw new HttpsError('failed-precondition', 'Your account has no email address. Use Share instead.');
    if (!emailReady()) throw new HttpsError('failed-precondition', 'Email is not switched on yet. Use Share instead.');
    await enforceRateLimit(request, 'statement-email', 10);
    const db = admin.firestore();
    let docs: StatementBooking[];
    if (bookingId) {
      const snap = await db.doc(`bookings/${bookingId}`).get();
      if (!snap.exists || snap.get('clientId') !== uid) throw new HttpsError('not-found', 'Unknown booking');
      docs = [snap.data() as StatementBooking];
    } else {
      docs = (await db.collection('bookings').where('clientId', '==', uid).get()).docs.map((x) => x.data() as StatementBooking);
    }
    const line = bookingId ? statementLine(docs[0]) : null;
    if (bookingId && !line) throw new HttpsError('failed-precondition', 'Nothing has been charged for this booking');
    const s = buildStatement(docs, line ? line.date.slice(0, 7) : month);
    if (!s.count) throw new HttpsError('failed-precondition', 'Nothing was charged that month');
    const subject = line ? `Your ApexVIP receipt ${line.ref}`.trim() : `Your ApexVIP statement for ${monthLabel(s.month)}`;
    const filename = line ? `apexvip-receipt-${line.ref.replace(/[^A-Za-z0-9-]/g, '') || 'trip'}.csv` : `apexvip-statement-${s.month}.csv`;
    const sent = await sendEmail(email, subject, statementText(s, line ? 'receipt' : 'statement'), [{ filename, type: 'text/csv', text: statementCsv(s) }]);
    if (!sent) throw new HttpsError('unavailable', 'The email did not send. Try again, or use Share instead.');
    return { emailed: true, to: email, count: s.count, total: s.total };
  }
);

// Check a booking against the Stripe intent it names. The intent must have
// been made for this client, this booking ref and this pickup date, be live,
// cover the fare, and not already back another booking. Returns the verified
// payment state to store, or the problem.
async function verifyStripeBooking(
  stripe: Stripe, bookingId: string, b: Booking,
): Promise<{ problem: string; fields: Record<string, unknown> }> {
  const db = admin.firestore();
  const piId = b.stripePaymentIntentId ? String(b.stripePaymentIntentId) : '';
  const siId = piId ? '' : (b.stripeSetupIntentId ? String(b.stripeSetupIntentId) : '');
  const field = piId ? 'stripePaymentIntentId' : 'stripeSetupIntentId';
  const intentId = piId || siId;
  const dupes = await db.collection('bookings').where(field, '==', intentId).limit(2).get();
  if (dupes.docs.some((x) => x.id !== bookingId)) {
    return { problem: `payment ${intentId} already backs another booking`, fields: {} };
  }
  const expected = expectedCashMinor(b, await coinsRedeemedFor(b.clientId, b.ref));
  const intent = piId ? await stripe.paymentIntents.retrieve(piId) : await stripe.setupIntents.retrieve(siId);
  const m = intent.metadata || {};
  if (m.kind !== STRIPE_BOOKING_METADATA_KIND || m.uid !== b.clientId || m.bookingRef !== b.ref) {
    return { problem: `payment ${intent.id} belongs to another booking`, fields: {} };
  }
  if ((m.date || '') !== (b.date || '') || (m.time || '') !== (b.time || '')) {
    return { problem: `payment ${intent.id} was made for a different pickup time`, fields: {} };
  }
  const fixedPickup = pickupAt(m.date, m.time);
  const common = {
    paymentProvider: 'stripe',
    paymentVerified: true,
    stripeCustomerId: stripeId(intent.customer),
    stripePaymentMethodId: stripeId(intent.payment_method),
    stripePickupAtMs: fixedPickup ? fixedPickup.getTime() : null,
  };
  if (piId) {
    const pi = intent as Stripe.PaymentIntent;
    if (pi.status !== 'requires_capture') return { problem: `payment ${pi.id} is ${pi.status}`, fields: {} };
    if (pi.amount + 100 < expected) {
      return { problem: `card holds £${(pi.amount / 100).toFixed(2)} but the booking needs £${(expected / 100).toFixed(2)}`, fields: {} };
    }
    return { problem: '', fields: { ...common, paymentStatus: 'authorized', stripeAmountMinor: pi.amount } };
  }
  const si = intent as Stripe.SetupIntent;
  if (si.status !== 'succeeded') return { problem: `saved card ${si.id} is ${si.status}`, fields: {} };
  const agreed = Number(m.amountMinor) || 0;
  if (agreed + 100 < expected) {
    return { problem: `card saved for £${(agreed / 100).toFixed(2)} but the booking needs £${(expected / 100).toFixed(2)}`, fields: {} };
  }
  return { problem: '', fields: { ...common, paymentStatus: 'card_saved', stripeAmountMinor: agreed } };
}

// A convoy's lead van carries the payment for the whole party. Each sibling van
// reads 'covered_by_lead' only once the lead's payment is verified and covers
// every van's fare; otherwise it reads 'pending' (the chauffeur collects). Run
// in a transaction so triggers for different vans can't overwrite each other.
async function settleConvoyCoverage(convoyId: string, clientId: string): Promise<void> {
  const db = admin.firestore();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(db.collection('bookings').where('convoyId', '==', convoyId));
    const vans = snap.docs.filter((x) => (x.data() as Booking).clientId === clientId);
    const leadDoc = vans.find((x) => Number((x.data() as Booking & { convoyVan?: unknown }).convoyVan) === 1);
    const lead = leadDoc ? (leadDoc.data() as Booking) : null;
    let covered = false;
    if (leadDoc && lead && lead.paymentVerified === true) {
      const coinsMinor = Math.round((await coinsRedeemedFor(clientId, lead.ref)) * 100);
      const partyMinor = vans.reduce((s, x) => s + Math.round((Number((x.data() as Booking).price) || 0) * 100), 0);
      covered = (Number(lead.stripeAmountMinor) || 0) + coinsMinor + 100 >= partyMinor;
    }
    for (const v of vans) {
      if (v.id === leadDoc?.id) continue;
      const cur = v.data() as Booking;
      // A van a voucher covers in full has nothing to collect either way.
      if (cur.paymentStatus === 'voucher') continue;
      const want = covered ? 'covered_by_lead' : 'pending';
      if (cur.paymentStatus !== want) {
        tx.set(v.ref, { paymentStatus: want, paymentCoveredBy: covered ? leadDoc!.id : null }, { merge: true });
      }
    }
  });
}

// Charge a saved card without the client present (they agreed to it when the
// card was saved). Manual capture holds it; otherwise it is taken outright.
// Card-only, so a server-side confirm can never need a redirect.
async function chargeSavedCard(
  stripe: Stripe, b: Booking, card: { customer: string; paymentMethod: string },
  amount: number, manual: boolean, idempotencyKey: string,
  extraMetadata: Record<string, string> = {},
): Promise<Stripe.PaymentIntent> {
  return stripe.paymentIntents.create(
    {
      amount, currency: 'gbp',
      customer: card.customer,
      payment_method: card.paymentMethod,
      payment_method_types: ['card'],
      off_session: true, confirm: true,
      ...(manual ? { capture_method: 'manual' as const } : {}),
      metadata: { ...extraMetadata, uid: String(b.clientId || ''), bookingRef: String(b.ref || ''), kind: STRIPE_BOOKING_METADATA_KIND },
      description: `ApexVIP ${b.ref || ''}`,
    },
    { idempotencyKey },
  );
}

// The saved card for a booking: from the verified booking, or recovered from
// the intent it was saved with.
function savedCard(b: Booking, pi: Stripe.PaymentIntent | null): { customer: string; paymentMethod: string } | null {
  const customer = (b.stripeCustomerId as string | undefined) || (pi ? stripeId(pi.customer) : null);
  const paymentMethod = (b.stripePaymentMethodId as string | undefined) || (pi ? stripeId(pi.payment_method) : null);
  return customer && paymentMethod ? { customer, paymentMethod } : null;
}

// What a booking's card should be charged now, in pence. For a convoy lead
// that is the party's fares for vans not cancelled, so a van cancelled before
// the journey is not charged.
async function chargeableMinor(b: Booking): Promise<number> {
  const coins = await coinsRedeemedFor(b.clientId, b.ref);
  const own = expectedCashMinor(b, coins);
  if (!b.convoyId || Number((b as { convoyVan?: unknown }).convoyVan) !== 1) return Math.min(own, Number(b.stripeAmountMinor) || own);
  const snap = await admin.firestore().collection('bookings').where('convoyId', '==', String(b.convoyId)).get();
  const live = snap.docs.map((x) => x.data() as Booking).filter((x) => x.clientId === b.clientId && x.status !== 'cancelled');
  const partyMinor = live.reduce((s, x) => s + Math.round((Number(x.price) || 0) * 100), 0);
  return Math.max(0, Math.min(Number(b.stripeAmountMinor) || partyMinor, partyMinor - Math.round(coins * 100)));
}

// On completion: capture the hold (a convoy lead captures only the vans that
// ran). If the hold lapsed on its own, or the card was only saved, charge the
// saved card instead. Failures park as capture_failed for the team, who can
// retry with "Collect fare".
async function captureStripeBooking(docRef: admin.firestore.DocumentReference, bookingId: string, b: Booking): Promise<void> {
  const stripe = stripeClient();
  if (!stripe) return;
  const captured = { paymentStatus: 'captured', paymentCapturedAt: admin.firestore.FieldValue.serverTimestamp() };
  try {
    const amount = await chargeableMinor(b);
    const pi = b.stripePaymentIntentId ? await stripe.paymentIntents.retrieve(String(b.stripePaymentIntentId)) : null;
    if (pi && pi.status === 'succeeded') { await docRef.set(captured, { merge: true }); return; }
    if (amount <= 0) {
      if (pi && pi.status === 'requires_capture') await stripe.paymentIntents.cancel(pi.id, {}, { idempotencyKey: `apexvip_release_${bookingId}` });
      await docRef.set({ paymentStatus: 'not_charged' }, { merge: true });
      return;
    }
    if (pi && pi.status === 'requires_capture') {
      await stripe.paymentIntents.capture(
        pi.id, amount < pi.amount ? { amount_to_capture: amount } : {},
        { idempotencyKey: `apexvip_capture_${bookingId}` },
      );
      await docRef.set({ ...captured, stripeCapturedMinor: Math.min(amount, pi.amount) }, { merge: true });
      return;
    }
    if (pi && pi.cancellation_reason !== 'automatic') {
      await docRef.set({ paymentStatus: 'capture_failed', paymentFailReason: `Hold was cancelled (${pi.cancellation_reason || pi.status})` }, { merge: true });
      return;
    }
    const card = savedCard(b, pi);
    if (!card) {
      await docRef.set({ paymentStatus: 'capture_failed', paymentFailReason: 'No live hold and no saved card' }, { merge: true });
      return;
    }
    const attempt = (Number((b as { paymentChargeAttempt?: unknown }).paymentChargeAttempt) || 0) + 1;
    const charged = await chargeSavedCard(stripe, b, card, amount, false, `apexvip_charge_${bookingId}_${attempt}`);
    if (charged.status === 'succeeded') {
      await docRef.set({ ...captured, stripePaymentIntentId: charged.id, stripeCapturedMinor: amount, paymentChargeAttempt: attempt }, { merge: true });
    } else {
      await docRef.set({ paymentStatus: 'capture_failed', paymentFailReason: `Charge ${charged.status}`, paymentChargeAttempt: attempt }, { merge: true });
    }
  } catch (err) {
    logger.error('stripe capture failed — needs ops attention', { booking: bookingId, err: errMessage(err) });
    await docRef.set({ paymentStatus: 'capture_failed', paymentFailReason: errMessage(err).slice(0, 200) }, { merge: true }).catch(() => {});
  }
}

// On cancellation: release the hold, unless the client cancelled inside the
// free window — then keep it for the team to charge the published
// late-cancellation fee or release it. A convoy's lead van carries the whole
// party's payment, so cancelling it always goes to the team.
async function settleStripeCancellation(docRef: admin.firestore.DocumentReference, bookingId: string, b: Booking): Promise<void> {
  const stripe = stripeClient();
  if (!stripe) return;
  // Server time, and the pickup fixed at checkout: neither can be moved by
  // editing the booking.
  const pickup = trustedPickupAt((b as { stripePickupAtMs?: unknown }).stripePickupAtMs, b.date, b.time);
  const outcome = b.convoyId ? 'fee_review' : cancellationOutcome(pickup, new Date(), b.cancelledBy);
  try {
    if (outcome === 'fee_review') {
      await docRef.set({ paymentStatus: 'cancel_fee_review' }, { merge: true });
      return;
    }
    const pi = b.stripePaymentIntentId ? await stripe.paymentIntents.retrieve(String(b.stripePaymentIntentId)) : null;
    if (pi && pi.status === 'requires_capture') {
      await stripe.paymentIntents.cancel(pi.id, {}, { idempotencyKey: `apexvip_release_${bookingId}` });
      await docRef.set({ paymentStatus: 'released' }, { merge: true });
    } else if (pi && pi.status === 'succeeded') {
      await docRef.set({ paymentStatus: 'refund_review' }, { merge: true });
    } else {
      await docRef.set({ paymentStatus: 'not_charged' }, { merge: true });
    }
  } catch (err) {
    logger.error('stripe cancellation settle failed', { booking: bookingId, err: errMessage(err) });
  }
}

// Hourly: authorize saved cards whose journeys are now close enough to hold,
// and retry verification for bookings Stripe could not be reached for at
// booking time. A decline marks the booking auth_failed and tells the client
// and the team.
export const authorizeSavedCards = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'Europe/London', secrets: [STRIPE_SECRET_KEY, SENDGRID_API_KEY], region: 'us-central1' },
  async () => {
    const stripe = stripeClient();
    if (!stripe) return;
    const db = admin.firestore();

    // Driver payouts interrupted part-way: settle them against Stripe.
    await recoverStalePayouts(stripe).catch((err) => logger.error('payout recovery sweep', errMessage(err)));

    const unverified = await db.collection('bookings').where('paymentStatus', '==', 'unverified').get();
    for (const doc of unverified.docs) {
      const b = doc.data() as Booking;
      if (b.status === 'cancelled' || (!b.stripePaymentIntentId && !b.stripeSetupIntentId)) continue;
      try {
        const v = await verifyStripeBooking(stripe, doc.id, b);
        if (v.problem) {
          await doc.ref.set({ fareFlagged: true, fareFlagReason: v.problem, paymentStatus: 'review' }, { merge: true });
        } else {
          await doc.ref.set(v.fields, { merge: true });
          if (b.convoyId) await settleConvoyCoverage(String(b.convoyId), String(b.clientId));
        }
      } catch (err) {
        logger.warn('re-verification failed', { booking: doc.id, err: errMessage(err) });
      }
    }

    const saved = await db.collection('bookings').where('paymentStatus', '==', 'card_saved').get();
    for (const doc of saved.docs) {
      const b = doc.data() as Booking;
      if (b.status === 'cancelled' || b.status === 'completed') continue;
      if (b.paymentVerified !== true || !b.stripeSetupIntentId) continue;
      const pickup = trustedPickupAt((b as { stripePickupAtMs?: unknown }).stripePickupAtMs, b.date, b.time);
      if (pickup && pickup.getTime() - Date.now() > STRIPE_AUTH_AHEAD_HOURS * 3600000) continue;
      const card = savedCard(b, null);
      let reason = '';
      if (!card) {
        reason = 'No saved card on file';
      } else {
        try {
          const amount = await chargeableMinor(b);
          // Keyed per saved card, so a new card gets a fresh attempt rather
          // than Stripe's cached decline.
          const pi = await chargeSavedCard(stripe, b, card, amount, true, `apexvip_auth_${doc.id}_${card.paymentMethod}`);
          if (pi.status === 'requires_capture') {
            await doc.ref.set({
              stripePaymentIntentId: pi.id, stripeAmountMinor: pi.amount, paymentStatus: 'authorized',
              paymentAuthorizedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
            continue;
          }
          reason = `Authorization ${pi.status}`;
        } catch (err) {
          reason = errMessage(err).slice(0, 200);
        }
      }
      await doc.ref.set({ paymentStatus: 'auth_failed', paymentFailReason: reason }, { merge: true });
      logger.warn('saved-card authorization failed', { booking: doc.id, reason });
      const ref = b.ref || doc.id;
      const text = `We couldn't authorise your card for booking ${ref}. Your ApexVIP concierge will be in touch to arrange payment before your journey.`;
      await Promise.all([
        sendPush(String(b.clientId || ''), 'Card authorisation needed', text, { ref, screen: 'trips' }).catch(() => {}),
        sendEmail(String(b.clientEmail || ''), 'Card authorisation needed', text).catch(() => {}),
        sendEmail(OPS_EMAIL, `Card authorisation failed — ${ref}`, `${ref}: ${reason}. Collect the fare or arrange payment from the admin console.`).catch(() => {}),
      ]);
    }
  }
);

// ── Repeat journeys ─────────────────────────────────────────────────────────
// Hourly: book each active repeat REPEAT_BOOK_AHEAD_HOURS before its pickup.
// The card that paid for the first journey is held for the fare first, and the
// booking is then written carrying that hold, so onBookingCreated checks and
// dispatches it like any other card booking. A decline skips that date and
// tells the client and the team; REPEAT_MAX_FAILURES in a row stops the series.
// Schedules live in recurring_bookings/{first booking id}; the client can only
// stop one (firestore.rules).
export const bookRepeatJourneys = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'Europe/London', secrets: [STRIPE_SECRET_KEY, SENDGRID_API_KEY], region: 'us-central1' },
  async () => {
    const stripe = stripeClient();
    if (!stripe) return;
    const db = admin.firestore();
    const now = new Date();
    const schedules = await db.collection('recurring_bookings').where('active', '==', true).get();
    if (schedules.empty) return;
    const bounds = await fareBounds();
    for (const doc of schedules.docs) {
      try {
        await bookRepeat(stripe, doc, now, bounds);
      } catch (err) {
        logger.error('repeat journey', { schedule: doc.id, err: errMessage(err) });
      }
    }
  }
);

async function bookRepeat(
  stripe: Stripe, doc: admin.firestore.QueryDocumentSnapshot, now: Date,
  bounds: { floor: number; ceiling: number },
): Promise<void> {
  const db = admin.firestore();
  const ts = admin.firestore.FieldValue.serverTimestamp();
  const r = doc.data() as Record<string, unknown>;
  // Schedules saved by older app versions name no first journey: nothing to book from.
  if (!isRepeatFreq(r.freq) || typeof r.sourceBookingId !== 'string' || !r.sourceBookingId) return;
  const freq = r.freq;
  const srcSnap = await db.doc(`bookings/${r.sourceBookingId}`).get();
  const b = srcSnap.exists ? (srcSnap.data() as Record<string, unknown>) : null;
  const stop = (reason: string) => doc.ref.set({ active: false, stoppedReason: reason, stoppedAt: ts }, { merge: true });
  const problem = repeatSourceProblem(b, r.clientId);
  if (problem === 'wait') return;
  if (problem || !b) { await stop(problem); return; }

  const firstDate = String(b.date);
  const time = String(b.time).trim();
  const anchorDay = Number(firstDate.slice(8, 10));
  // Never before the first journey, whatever the schedule says.
  const last = typeof r.lastDate === 'string' && r.lastDate > firstDate ? r.lastDate : firstDate;
  const date = upcomingRepeatDate(freq, last, time, now, anchorDay);
  if (!date) { await stop('The first journey has no date to repeat from.'); return; }
  if (r.nextDate !== date) await doc.ref.set({ nextDate: date }, { merge: true });
  if (!repeatDue(date, time, now)) return;

  const clientId = String(b.clientId);
  const clientEmail = String(b.clientEmail || '');
  const when = repeatWhen(date, time);
  const ref = repeatRef(b.ref, date);
  const advance = (extra: Record<string, unknown>) => doc.ref.set(
    { lastDate: date, nextDate: nextRepeatDate(freq, date, anchorDay), ...extra }, { merge: true });
  const bookingId = `repeat_${doc.id}_${date}`;
  const bookingDoc = db.doc(`bookings/${bookingId}`);
  if ((await bookingDoc.get()).exists) { await advance({ lastBookingId: bookingId }); return; }

  const payload = repeatBookingPayload(b, date, ref, doc.id);
  const fare = Number(payload.price) || 0;
  if (fare < bounds.floor || fare > bounds.ceiling) {
    await stop(`The fare of £${fare} is outside the current price range.`);
    const text = `Your repeat journeys have stopped because our prices have changed. Book again in the app to see the new fare.`;
    await Promise.all([
      sendPush(clientId, 'Repeat journeys stopped', text, { screen: 'trips' }),
      sendEmail(clientEmail, 'Repeat journeys stopped', text),
    ].map((p) => p.catch(() => {})));
    return;
  }

  const card = { customer: String(b.stripeCustomerId), paymentMethod: String(b.stripePaymentMethodId) };
  let pi: Stripe.PaymentIntent | null = null;
  let reason = '';
  try {
    pi = await chargeSavedCard(stripe, payload as Booking, card, Math.round(fare * 100), true,
      `apexvip_repeat_${bookingId}_${card.paymentMethod}`, { date, time });
    if (pi.status !== 'requires_capture') reason = `Authorization ${pi.status}`;
  } catch (err) {
    reason = errMessage(err).slice(0, 200);
  }
  if (reason || !pi) {
    // A hold that needs the client present (3D Secure) is no use unattended.
    if (pi && pi.status !== 'canceled') await stripe.paymentIntents.cancel(pi.id).catch(() => {});
    const failures = (Number(r.failures) || 0) + 1;
    const ended = failures >= REPEAT_MAX_FAILURES;
    await advance({
      failures, lastError: reason || 'No authorization',
      ...(ended ? { active: false, stoppedReason: 'The card was declined twice in a row.', stoppedAt: ts } : {}),
    });
    logger.warn('repeat journey not booked', { schedule: doc.id, date, reason });
    const text = ended
      ? `We couldn't take payment for your repeat journey on ${when}, so it isn't booked and your repeats have stopped. Book again in the app to start them with another card.`
      : `We couldn't take payment for your repeat journey on ${when}, so that one isn't booked. Book it in the app if you still need it. Your later repeats are unchanged.`;
    await Promise.all([
      sendPush(clientId, 'Repeat journey not booked', text, { ref, screen: 'trips' }),
      sendEmail(clientEmail, 'Repeat journey not booked', text),
      sendEmail(OPS_EMAIL, `Repeat journey not booked — ${ref}`,
        `${ref} (${when}) for ${String(b.clientName || clientId)}: ${reason}.${ended ? ' The series has stopped.' : ''}`),
    ].map((p) => p.catch(() => {})));
    return;
  }

  try {
    await bookingDoc.create({ ...payload, stripePaymentIntentId: pi.id, createdAt: ts });
  } catch (err) {
    // create() fails if another run wrote it first; that booking stands.
    if (!(await bookingDoc.get()).exists) {
      await stripe.paymentIntents.cancel(pi.id).catch(() => {});
      throw err;
    }
  }
  await advance({ lastBookingId: bookingId, lastBookedAt: ts, failures: 0, lastError: null });
  const where = String(b.pickup || b.airport || '');
  await sendPush(clientId, 'Repeat journey booked',
    `Your journey on ${when}${where ? ` from ${where}` : ''} is booked. £${fare} is held on your card.`,
    { ref, screen: 'trips' }).catch(() => {});
}

// ADMIN ONLY: money moves out of (or into) the business here, so ownership is
// not enough. Each click sends its own idempotencyKey, so a deliberate repeat
// (a second partial refund) is a new action and a network retry is not.
//   release    — cancel a live hold; the journey will not be charged by card
//   charge_fee — take the late-cancellation fee from the hold or saved card
//   collect    — take the fare (or `amount` GBP) from the hold or saved card
//   refund     — refund a charged fare, in full or `amount` GBP in part
export const manageBookingPayment = onCall(
  { secrets: [STRIPE_SECRET_KEY], region: 'us-central1' },
  async (request: CallableRequest<ManageBookingPaymentInput>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    if (!(await isAdminUid(request.auth.uid))) throw new HttpsError('permission-denied', 'Payments are managed by the operations team');
    const d = request.data || {};
    const action = String(d.action || '');
    const nonce = String(d.idempotencyKey || '').trim();
    if (!d.bookingId || !['release', 'charge_fee', 'collect', 'refund'].includes(action) || !nonce || nonce.length > 100) {
      throw new HttpsError('invalid-argument', 'bookingId, a valid action and an idempotencyKey are required');
    }
    const docRef = admin.firestore().doc(`bookings/${d.bookingId}`);
    const snap = await docRef.get();
    if (!snap.exists) throw new HttpsError('not-found', 'Booking not found');
    const b = snap.data() as Booking;
    if (!b.stripePaymentIntentId && !b.stripeSetupIntentId) throw new HttpsError('failed-precondition', 'This booking was not paid through Stripe');
    const stripe = stripeClient();
    if (!stripe) throw new HttpsError('failed-precondition', 'Stripe is not configured');
    const bookingId = String(d.bookingId);
    const key = `apexvip_${action}_${bookingId}_${nonce}`;
    try {
      const pi = b.stripePaymentIntentId ? await stripe.paymentIntents.retrieve(String(b.stripePaymentIntentId)) : null;
      const live = !!pi && pi.status === 'requires_capture';
      const charged = !!pi && pi.status === 'succeeded';
      const extra: Record<string, unknown> = {};
      let paymentStatus: string;
      const takeFromCard = async (amount: number): Promise<void> => {
        if (live) {
          await stripe.paymentIntents.capture(pi!.id, amount < pi!.amount ? { amount_to_capture: amount } : {}, { idempotencyKey: key });
          extra.stripeCapturedMinor = Math.min(amount, pi!.amount);
          return;
        }
        const card = savedCard(b, pi);
        if (!card) throw new HttpsError('failed-precondition', 'No live hold and no saved card to charge');
        const c = await chargeSavedCard(stripe, b, card, amount, false, key);
        if (c.status !== 'succeeded') throw new HttpsError('failed-precondition', `Card charge ${c.status}`);
        extra.stripePaymentIntentId = c.id;
        extra.stripeCapturedMinor = amount;
      };
      if (action === 'release') {
        if (charged) throw new HttpsError('failed-precondition', 'This fare was already charged — use Refund');
        if (live) await stripe.paymentIntents.cancel(pi!.id, {}, { idempotencyKey: key });
        paymentStatus = live ? 'released' : 'not_charged';
      } else if (action === 'charge_fee') {
        if (charged) throw new HttpsError('failed-precondition', 'This fare was already charged — use Refund');
        const base = pi ? pi.amount : (Number(b.stripeAmountMinor) || expectedCashMinor(b));
        await takeFromCard(lateCancelFeeMinor(base));
        paymentStatus = 'cancel_fee_captured';
      } else if (action === 'collect') {
        if (charged) throw new HttpsError('failed-precondition', 'This fare was already charged');
        const amount = d.amount != null ? toMinorUnits(d.amount) : await chargeableMinor(b);
        if (live && amount > pi!.amount) throw new HttpsError('invalid-argument', 'More than the card holds — collect the hold, then charge the rest separately');
        await takeFromCard(amount);
        paymentStatus = 'captured';
        extra.paymentCapturedAt = admin.firestore.FieldValue.serverTimestamp();
      } else {
        if (!charged) throw new HttpsError('failed-precondition', 'Only a charged fare can be refunded');
        const amount = d.amount != null ? toMinorUnits(d.amount) : undefined;
        if (amount != null && amount > pi!.amount_received) throw new HttpsError('invalid-argument', 'Refund exceeds the amount charged');
        await stripe.refunds.create({ payment_intent: pi!.id, ...(amount != null ? { amount } : {}) }, { idempotencyKey: key });
        paymentStatus = amount != null && amount < pi!.amount_received ? 'partially_refunded' : 'refunded';
      }
      await docRef.set({
        ...extra, paymentStatus,
        paymentManagedAt: admin.firestore.FieldValue.serverTimestamp(), paymentManagedBy: request.auth.uid,
      }, { merge: true });
      logger.info('booking payment managed', { booking: bookingId, action, paymentStatus });
      return { paymentStatus };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error('manageBookingPayment', { booking: bookingId, action, err: errMessage(err) });
      throw new HttpsError('unavailable', errMessage(err));
    }
  }
);

// ── Booking-lifecycle notifications ─────────────────────────────────────────
// Firestore-triggered: emails (SendGrid) and texts (Twilio) the client as their
// booking moves through its lifecycle. Providers are called directly via fetch.
// All credentials are secrets; if a provider isn't configured it's skipped, so a
// partial setup never errors. Set the non-secret from-address/number via env.

const TWILIO_ACCOUNT_SID = defineSecret('TWILIO_ACCOUNT_SID');
const TWILIO_AUTH_TOKEN  = defineSecret('TWILIO_AUTH_TOKEN');

const NOTIFY_FROM_EMAIL = process.env.NOTIFY_FROM_EMAIL || 'concierge@apexvip.com';
const NOTIFY_FROM_NAME  = process.env.NOTIFY_FROM_NAME  || 'ApexVIP';
const TWILIO_FROM_NUMBER = process.env.TWILIO_FROM_NUMBER || '';
const OPS_EMAIL = process.env.OPS_EMAIL || NOTIFY_FROM_EMAIL; // fleet/compliance inbox

/** Sends a plain-text email. Resolves true only when SendGrid accepted it. */
interface EmailAttachment { filename: string; type: string; text: string }

// No SendGrid in the emulator: tests set EMAIL_TEST_OUTBOX=1 and read each
// email from email_outbox. FUNCTIONS_EMULATOR is only set by the emulator.
const EMAIL_OUTBOX = process.env.FUNCTIONS_EMULATOR === 'true' && process.env.EMAIL_TEST_OUTBOX === '1';
const emailReady = () => EMAIL_OUTBOX || !!secretValue(SENDGRID_API_KEY);

async function sendEmail(to: string, subject: string, text: string, attachments: EmailAttachment[] = []): Promise<boolean> {
  if (EMAIL_OUTBOX && to) {
    await admin.firestore().collection('email_outbox').add({ to, subject, text, attachments, at: admin.firestore.FieldValue.serverTimestamp() });
    return true;
  }
  const key = secretValue(SENDGRID_API_KEY);
  if (!key || !to) return false;
  const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: NOTIFY_FROM_EMAIL, name: NOTIFY_FROM_NAME },
      subject,
      content: [{ type: 'text/plain', value: text }],
      ...(attachments.length ? {
        attachments: attachments.map((a) => ({
          content: Buffer.from(a.text, 'utf8').toString('base64'), filename: a.filename, type: a.type, disposition: 'attachment',
        })),
      } : {}),
    }),
  });
  if (!res.ok) logger.warn('SendGrid', res.status, await res.text().catch(() => ''));
  return res.ok;
}

async function sendSms(to: string, body: string): Promise<void> {
  const sid = secretValue(TWILIO_ACCOUNT_SID), tok = secretValue(TWILIO_AUTH_TOKEN);
  if (!sid || !tok || !TWILIO_FROM_NUMBER || !to) return;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + Buffer.from(`${sid}:${tok}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: TWILIO_FROM_NUMBER, Body: body }),
  });
  if (!res.ok) logger.warn('Twilio', res.status, await res.text().catch(() => ''));
}

const CLIENT_APP_URL = process.env.CLIENT_APP_URL || 'https://apexvip.uk/apexvip-client.html';
// There's no FCM emulator: emulator tests set PUSH_TEST_OUTBOX=1 and read each
// push from push_outbox instead. FUNCTIONS_EMULATOR is only set by the
// emulator, so this can't switch pushes off in production.
const PUSH_OUTBOX = process.env.FUNCTIONS_EMULATOR === 'true' && process.env.PUSH_TEST_OUTBOX === '1';

// FCM push to every device the user has registered (web SW tokens and the iOS
// apps all write into fcm_tokens/{uid}: legacy single `token` field plus a
// `tokens` array). Dead registrations are pruned so the doc self-heals as
// devices are wiped or reinstalled. `link` is the page a browser opens when
// the notification is tapped: the client app unless a driver is being told.
async function sendPush(uid: string, title: string, body: string, data: Record<string, string>,
  link: string = CLIENT_APP_URL): Promise<void> {
  if (!uid) return;
  const ref = admin.firestore().collection('fcm_tokens').doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return;
  const d = snap.data() || {};
  const tokens = Array.from(new Set([
    ...(Array.isArray(d.tokens) ? d.tokens : []),
    ...(typeof d.token === 'string' && d.token ? [d.token] : []),
  ])).filter((t): t is string => typeof t === 'string' && t.length > 0);
  if (!tokens.length) return;
  if (PUSH_OUTBOX) {
    await admin.firestore().collection('push_outbox').add({ uid, title, body, data, link, tokens });
    return;
  }
  const res = await admin.messaging().sendEachForMulticast({
    tokens,
    notification: { title, body },
    data,
    apns: { payload: { aps: { sound: 'default' } } },
    // A browser shows the notification itself (firebase-messaging-sw.js leaves
    // notification messages alone, or it would show twice) and opens `link`.
    webpush: { fcmOptions: { link } },
  });
  const dead = tokens.filter((_, i) => {
    const err = res.responses[i].error;
    return !!err && /not-registered|invalid-registration|invalid-argument/i.test(`${err.code} ${err.message}`);
  });
  if (dead.length) {
    await ref.set({ tokens: admin.firestore.FieldValue.arrayRemove(...dead) }, { merge: true }).catch(() => {});
    // The legacy field can hold a dead token too — clear it rather than resend forever.
    if (typeof d.token === 'string' && dead.includes(d.token)) {
      await ref.set({ token: admin.firestore.FieldValue.delete() }, { merge: true }).catch(() => {});
    }
  }
  logger.info('push sent', { uid, devices: tokens.length - dead.length, pruned: dead.length });
}

// ── Driver job alerts ───────────────────────────────────────────────────────
// The driver app rings a new job itself while it's open on screen. A push
// reaches the driver whose phone is locked, in another app, or offline: every
// driver in the job's market who could take it (online, or offline outside
// quiet hours; not on a trip; on the road; see jobAlertRecipients), and the
// driver the team assigns a job to by hand, whatever the time.

async function pushDrivers(ids: string[], msg: { title: string; body: string }, data: Record<string, string>): Promise<void> {
  const results = await Promise.allSettled(ids.map((id) => sendPush(id, msg.title, msg.body, data, DRIVER_APP_URL)));
  results.forEach((r, i) => {
    if (r.status === 'rejected') logger.warn('driver push failed', { driver: ids[i], err: errMessage(r.reason) });
  });
}

// A job goes on offer: dispatched by onBookingCreated, broadcast from the admin
// console, or put back on offer. Only the server and admins can do that (see
// the open_jobs rules); a driver's claim moves it off 'open' and alerts no one.
export const alertDriversNewJob = onDocumentWritten(
  { document: 'open_jobs/{jobId}', region: 'us-central1' },
  async (event) => {
    const before = event.data?.before?.exists ? (event.data.before.data() as { status?: string }) : null;
    const after = event.data?.after?.exists ? (event.data.after.data() as AlertJob & { status?: string; market?: string }) : null;
    if (!after || after.status !== 'open' || before?.status === 'open') return;
    // Quiet hours (settings/dispatch.quietHours, overnight by default, in the
    // market's time): offline drivers aren't woken; online ones still hear.
    const disp = await admin.firestore().doc('settings/dispatch').get().catch(() => null);
    const quiet = inQuietHours(localMinutes(new Date(), marketTimeZone(after.market)),
      (disp?.data() as { quietHours?: unknown } | undefined)?.quietHours);
    const drivers = await admin.firestore().collection('drivers').limit(1000).get();
    const ids = jobAlertRecipients(
      drivers.docs.map((d) => ({ ...(d.data() as Omit<AlertDriver, 'id'>), id: d.id })), after.market, { quiet });
    logger.info('new job alert', { job: event.params.jobId, market: after.market || 'london', quiet, drivers: ids.length });
    if (!ids.length) return;
    await pushDrivers(ids, jobAlertMessage(after, 'open'), { kind: 'new_job', screen: 'home', jobId: event.params.jobId });
  });

// The team assigned a job by hand (admin console → Assign): the jobs doc starts
// 'pending' until the driver accepts. A driver's own claim starts 'accepted'.
export const alertDriverAssignedJob = onDocumentCreated(
  { document: 'jobs/{jobId}', region: 'us-central1' },
  async (event) => {
    const j = event.data?.data() as (AlertJob & { status?: string; driverId?: string }) | undefined;
    if (!j || j.status !== 'pending' || !j.driverId) return;
    logger.info('assigned job alert', { job: event.params.jobId, driver: j.driverId });
    await pushDrivers([String(j.driverId)], jobAlertMessage(j, 'assigned'), { kind: 'job_assigned', screen: 'jobs', jobId: event.params.jobId });
  });

// Takes open_jobs/{bookingId} off the Available list (status 'closed'), unless
// a driver claimed it first: only an 'open' job is touched, in a transaction.
async function closeOpenJob(bookingId: string, reason: string): Promise<boolean> {
  const db = admin.firestore();
  const ref = db.collection('open_jobs').doc(bookingId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || (snap.data() as { status?: string }).status !== 'open') return false;
    tx.update(ref, { status: 'closed', closedReason: reason, closedAt: admin.firestore.FieldValue.serverTimestamp() });
    return true;
  });
}

// Every 30 minutes: close open jobs whose pickup time has gone, whose booking
// no longer needs a driver, or with no date that were offered over 12 hours
// ago. Catches what the booking trigger can't (time passing) and jobs left
// over from before it.
export const sweepOpenJobs = onSchedule(
  { schedule: 'every 30 minutes', timeZone: 'Europe/London', region: 'us-central1' },
  async () => {
    const db = admin.firestore();
    const open = await db.collection('open_jobs').where('status', '==', 'open').limit(500).get();
    if (open.empty) return;
    const bookings = await db.getAll(...open.docs.map((d) =>
      db.collection('bookings').doc(String((d.data() as { bookingDocId?: string }).bookingDocId || d.id))));
    const now = Date.now();
    let closed = 0;
    for (let i = 0; i < open.docs.length; i++) {
      const j = open.docs[i].data() as { date?: string; time?: string; createdAt?: { toMillis?: () => number } };
      const b = bookings[i].exists ? (bookings[i].data() as Booking) : null;
      const reason = openJobCloseReason(b, { date: j.date, time: j.time, createdAtMs: j.createdAt?.toMillis?.() }, now);
      if (reason && await closeOpenJob(open.docs[i].id, reason).catch(() => false)) closed++;
    }
    logger.info('open jobs swept', { open: open.size, closed });
  });

export const onBookingWrite = onDocumentWritten(
  { document: 'bookings/{bookingId}', secrets: [SENDGRID_API_KEY, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, SQUARE_ACCESS_TOKEN, STRIPE_SECRET_KEY], region: 'us-central1' },
  async (event) => {
    const before = event.data && event.data.before && event.data.before.exists ? event.data.before.data() as Booking : null;
    const after  = event.data && event.data.after  && event.data.after.exists  ? event.data.after.data()  as Booking : null;
    // Assigned, started, cancelled, flagged or deleted: it comes off the
    // driver app's Available list.
    if (before && bookingNeedsDriver(before) && !bookingNeedsDriver(after)) {
      const reason = openJobCloseReason(after, {}, Date.now()) || 'booking changed';
      await closeOpenJob(event.params.bookingId, reason).catch((err) =>
        logger.error('close open job', { booking: event.params.bookingId, err: errMessage(err) }));
    }
    const kind = bookingEvent(before, after);
    if (!kind) return;
    // On completion, CAPTURE the pre-authorized card payment. processSquarePayment
    // authorizes with autocomplete:false; without this step the hold expires in
    // ~7 days and the platform collects nothing while still owing the driver.
    // Idempotent: a payment already completed just errors and is ignored.
    if (kind === 'completed' && after && after.squarePaymentId && !(after as Record<string, unknown>).paymentCapturedAt) {
      try {
        await squareFetch(`/payments/${encodeURIComponent(String(after.squarePaymentId))}/complete`, {}, secretValue(SQUARE_ACCESS_TOKEN));
        await event.data!.after.ref.set({ paymentStatus: 'captured', paymentCapturedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        logger.info('payment captured on completion', { booking: event.params.bookingId });
      } catch (err) {
        const msg = errMessage(err);
        if (/COMPLETED|already/i.test(msg)) {
          await event.data!.after.ref.set({ paymentStatus: 'captured', paymentCapturedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
        } else {
          logger.error('payment capture failed — needs ops attention', { booking: event.params.bookingId, err: msg });
          await event.data!.after.ref.set({ paymentStatus: 'capture_failed' }, { merge: true }).catch(() => {});
        }
      }
    }
    // Stripe: capture the fare on completion (unless the booking failed its
    // payment checks — then the team resolves it), and settle the hold on
    // cancellation per the free-cancellation window.
    // Only a verified Stripe booking (a convoy's lead van) moves money. A
    // journey that was cancelled, released, or already charged is not charged
    // again by flipping its status to completed.
    if (after && after.paymentVerified === true && (after.stripePaymentIntentId || after.stripeSetupIntentId)) {
      if (kind === 'completed' && before?.status !== 'cancelled' && !after.paymentCapturedAt
          && !after.fareFlagged && !STRIPE_NO_CHARGE.has(String(after.paymentStatus || ''))) {
        await captureStripeBooking(event.data!.after.ref, event.params.bookingId, after);
      } else if (kind === 'cancelled') {
        await settleStripeCancellation(event.data!.after.ref, event.params.bookingId, after);
      }
    }
    // On cancellation, fan out to the dispatch artifacts the client can't touch
    // (rules make jobs/open_jobs driver/admin-only): retract the open_job so no
    // new driver claims it, and mark any claimed job cancelled so the driver's
    // app drops it before they drive to a dead pickup.
    // A booking cancelled before it ran gives its voucher use back.
    if (kind === 'cancelled' && after && after.voucherCode) {
      await releaseBookingVoucher(event.params.bookingId, after).catch((err) =>
        logger.error('voucher release', { booking: event.params.bookingId, err: errMessage(err) }));
    }
    if (kind === 'cancelled') {
      const db = admin.firestore();
      await db.collection('open_jobs').doc(event.params.bookingId).delete().catch(() => {});
      try {
        const jobs = await db.collection('jobs').where('bookingDocId', '==', event.params.bookingId).get();
        const batch = db.batch();
        jobs.docs.forEach((j) => batch.set(j.ref, { status: 'cancelled', cancelledAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true }));
        await batch.commit();
      } catch (err) { logger.error('cancel fan-out', errMessage(err)); }
    }
    // On completion, record the driver's earning to the payout ledger
    // (idempotent — one entry per booking). Settled later via payoutDriver.
    // Share = 80% under the commission model, admin-set under subscription.
    if (kind === 'completed' && after && after.driverId) {
      try {
        const amount = driverEarning(after, await platformCommissionPct());
        // Fare sanity: the fare fields are client-written, so never let an
        // inflated (or flagged) booking mint an oversized payout — park it for
        // ops review instead.
        const { ceiling } = await fareBounds();
        if (after.fareFlagged || amount > ceiling) {
          logger.error('payout skipped — fare flagged or over ceiling', { booking: event.params.bookingId, amount, ceiling });
          await admin.firestore().doc(`bookings/${event.params.bookingId}`).set({ fareFlagged: true, payoutStatus: 'review' }, { merge: true });
        } else if (amount > 0) {
          const entry: DriverPayout = {
            driverId: after.driverId,
            bookingRef: after.ref || event.params.bookingId,
            amount, currency: after.currency || 'GBP',
            status: 'owed',
            source: 'trip', // distinguishes trips from AXC cash-outs for the milestone count
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          };
          // Create exactly once. A second 'completed' write (or a paid entry
          // being replayed) must never resurrect the ledger row and cause a
          // double payout, so only write when the doc does not already exist.
          const ref = admin.firestore().collection('driver_payouts').doc(event.params.bookingId);
          await admin.firestore().runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (snap.exists) return;
            tx.set(ref, entry);
          });
          // Pay the driver straight away from this trip's card payment; a
          // convoy's lead van also pays any of its vans that finished first.
          await autoPayTrip(event.params.bookingId).catch((err) =>
            logger.error('auto payout', { booking: event.params.bookingId, err: errMessage(err) }));
          if (after.paymentVerified === true && after.convoyId) {
            await autoPayCoveredTrips(event.params.bookingId).catch((err) =>
              logger.error('auto payout (convoy)', { booking: event.params.bookingId, err: errMessage(err) }));
          }
          // ApexCoin: the driver earns a % of their pay (admin-tunable, default
          // 2%). The deterministic ledger id makes this idempotent — create()
          // throws if the trip already paid out coins (onDocumentWritten can
          // fire more than once).
          const axc = driverCoinsEarned(amount, (await platformCoinRates()).driverPct);
          if (axc > 0) {
            await creditCoins({
              ledgerId: `driverearn_${event.params.bookingId}`,
              balanceRef: admin.firestore().doc(`drivers/${after.driverId}`),
              balanceField: 'apexcoin',
              entry: { uid: after.driverId, role: 'driver', type: 'earn', amount: axc, reason: after.serviceLabel || 'Trip', ref: after.ref || event.params.bookingId },
            });
          }
          // Milestone: every 50th completed trip pays a 25 AXC bonus. The count
          // includes only trip rows (not AXC cash-outs); the deterministic
          // ledger id `milestone_{uid}_{count}` makes trigger re-fires no-ops.
          try {
            const count = (await admin.firestore().collection('driver_payouts')
              .where('driverId', '==', after.driverId).where('source', '==', 'trip')
              .count().get()).data().count;
            const bonus = milestoneBonusAt(count);
            if (bonus > 0) {
              await creditCoins({
                ledgerId: `milestone_${after.driverId}_${count}`,
                balanceRef: admin.firestore().doc(`drivers/${after.driverId}`),
                balanceField: 'apexcoin',
                entry: { uid: after.driverId, role: 'driver', type: 'earn', amount: bonus, reason: `Milestone · ${count} trips` },
              });
              logger.info('driver milestone bonus', { driverId: after.driverId, count, bonus });
            }
          } catch (err) { logger.error('milestone bonus', errMessage(err)); }
        }
      } catch (err) { logger.error('payout ledger', errMessage(err)); }
    }
    const msg = bookingMessage(kind, after as Booking);
    if (!msg) return;
    const [subject, text] = msg;
    const a = after as Booking;
    const email = a.clientEmail || a.email || '';
    const phone = a.clientPhone || a.phone || '';
    const clientUid = typeof (a as Record<string, unknown>).clientId === 'string' ? String((a as Record<string, unknown>).clientId) : '';
    try {
      await Promise.all([
        sendEmail(email, subject, text),
        sendSms(phone, `ApexVIP: ${text}`),
        sendPush(clientUid, subject, text, { ref: String(a.ref || event.params.bookingId), kind, screen: 'trips' })
          .catch((err) => logger.warn('push', errMessage(err))),
      ]);
      logger.info('booking notification sent', { kind, ref: a.ref || event.params.bookingId });
    } catch (err) {
      logger.error('onBookingWrite', errMessage(err));
    }
  }
);


/* ===========================================================================
 * parseBookingIntent — ApexAI concierge brain (apexvip-client.html + driver app)
 *
 * The client's ApexAI chat and the driver assistant call this. It uses Claude to
 * turn a free-text request ("collect me from Mayfair tomorrow at 9 for Heathrow
 * T5, BA247") into the exact structured intent the client already consumes —
 * `{intent, reply, serviceType, pickup, dropoff, airport, flight, date, time, …}`
 * — by forcing a single structured tool call. If this function is absent or
 * errors, the client falls back to its on-device `_parseIntentLocal` parser, so a
 * partial deploy never breaks the chat. Uses the Anthropic SDK server-side; the
 * browser never holds the Anthropic key.
 *
 * Note: hotel discovery is resolved on-device before this is called, so we focus
 * on rides, quotes, modifications, recurring trips, flight updates and chat.
 * =========================================================================== */
// Sonnet by default: intent extraction + a short concierge reply doesn't need
// Opus, and this endpoint is guest-reachable — cost scales with strangers.
// Override with APEXAI_MODEL for A/B or an upgrade.
const APEXAI_MODEL = process.env.APEXAI_MODEL || 'claude-sonnet-5';

const APEXAI_INTENT_TOOL: Anthropic.Tool = {
  name: 'booking_intent',
  description: 'Return the structured booking intent parsed from the guest\'s message, plus a warm concierge reply.',
  input_schema: {
    type: 'object',
    properties: {
      reply:       { type: 'string', description: 'A short, warm reply in the voice of a luxury London chauffeur concierge. Confirm what you understood, or ask for the one missing detail. Never invent a booking that was not requested.' },
      intent:      { type: 'string', enum: ['book', 'quote', 'modify', 'recurring', 'flight_update', 'suggest', 'chat'], description: 'The guest\'s primary intent.' },
      serviceType: { type: 'string', enum: ['airport', 'hourly', 'day', 'point'], description: 'airport = airport transfer; hourly = by the hour; day = full-day chauffeur; point = point-to-point A→B.' },
      pickup:      { type: 'string', description: 'Pickup address/area exactly as the guest gave it. Empty if not stated.' },
      dropoff:     { type: 'string', description: 'Destination (non-airport). Empty if not stated.' },
      airport:     { type: 'string', description: 'Airport + terminal if relevant, e.g. "Heathrow T5", "Gatwick North", "London City Airport". Empty otherwise.' },
      flight:      { type: 'string', description: 'Flight number in uppercase with no space, e.g. "BA247". Empty if none.' },
      date:        { type: 'string', description: 'Travel date resolved to ISO YYYY-MM-DD using the provided current date. Empty if not stated.' },
      time:        { type: 'string', description: 'Pickup time as "HH:MM" (24h) or "3pm". Empty if not stated.' },
      vehicle:     { type: 'string', description: 'Requested vehicle if named, e.g. "Mercedes S-Class", "V-Class". Empty otherwise.' },
      passengers:  { type: 'integer', description: 'Passenger count if stated, else 0.' },
      suggestedPickupTime: { type: 'string', description: 'If a flight/airport is involved, a sensible pickup time accounting for travel + check-in, as "HH:MM". Empty otherwise.' },
      stops: {
        type: 'array',
        description: 'For multi-stop / day itineraries, the ordered stops. Empty for simple trips.',
        items: { type: 'object', properties: { name: { type: 'string' }, address: { type: 'string' } }, required: ['name'] },
      },
      paPassenger: {
        type: 'object',
        description: 'Set only if the guest is booking on behalf of someone else (a personal-assistant booking).',
        properties: { name: { type: 'string' }, notes: { type: 'string' } },
      },
      suggestions:  { type: 'array', description: 'For intent "suggest": 2–4 curated experience or destination ideas.', items: { type: 'string' } },
      modifyBookingRef: { type: 'string', description: 'For intent "modify": the booking reference (e.g. "APX-1234") to change.' },
      modifyFields: {
        type: 'object',
        description: 'For intent "modify": only the fields to change.',
        properties: { date: { type: 'string' }, time: { type: 'string' }, pickup: { type: 'string' }, dropoff: { type: 'string' } },
      },
      recurringPattern: { type: 'string', description: 'For intent "recurring": a short human description of the cadence, e.g. "every weekday 07:30".' },
      priceEstimate:    { type: 'number', description: 'For intent "quote": the £ estimate computed from the provided rate card (GUEST CONTEXT rateCard) for the requested service. 0 if no rate card was provided or the service cannot be priced.' },
    },
    required: ['reply', 'intent'],
  },
};

async function apexCallClaude(p: ParseBookingInput, apiKey: string): Promise<Record<string, unknown>> {
  const { message, history, trips, now, mode, context } = p;
  const today = (typeof now === 'string' && now) || new Date().toISOString();

  if (mode === 'driver') {
    const sys =
      'You are ApexAI, the in-app assistant for an ApexVIP chauffeur driver. Be concise, ' +
      'practical and supportive — help with their jobs, earnings, schedule, going on/offline, ' +
      'navigation tips and app questions. Plain text only, a few sentences at most.' +
      (context ? ` Driver context: ${JSON.stringify(context).slice(0, 600)}.` : '');
    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model: APEXAI_MODEL,
      max_tokens: 400,
      system: sys,
      messages: [{ role: 'user', content: String(message || '').slice(0, 1000) }],
    };
    const data = await anthropicMessages(body, apiKey);
    const text = data.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    return { reply: text || 'How can I help with your next job?' };
  }

  if (mode === 'velvet') {
    // Velvet (concierge/) — the all-in-one VIP concierge desk. Free-text chat
    // inside one request thread; the desk (not the model) issues options,
    // prices and confirmations, so the persona must never invent them.
    const sys =
      'You are ApexAI, the live assistant on the ApexVIP Concierge desk — the all-in-one VIP concierge ' +
      '(travel, dining, events & tickets, chauffeur, personal shopping, home & errands, wellness, gifting). ' +
      `The current date/time is ${today} (Europe/London). ` +
      'You are chatting inside a single concierge request thread. Be warm, discreet and brief — 2–4 sentences, ' +
      'in the voice of a five-star concierge. Answer questions, refine the brief, and offer concrete, tasteful ' +
      'ideas for the request at hand. For chauffeur or ride needs, capture the details and say the desk will ' +
      'arrange the car with ApexVIP. Never invent confirmed bookings, availability or prices — priced options ' +
      'and confirmations only ever come from the desk itself. Plain text only.' +
      (context ? ` The request brief: ${JSON.stringify(context).slice(0, 800)}.` : '');
    const turns: Anthropic.MessageParam[] = (Array.isArray(history) ? history : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-8)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content as string }));
    turns.push({ role: 'user', content: String(message || '').slice(0, 1000) });
    const data = await anthropicMessages({
      model: APEXAI_MODEL,
      max_tokens: 500,
      system: sys,
      messages: turns,
    }, apiKey);
    const text = data.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    return { reply: text || 'Of course — leave it with me.' };
  }

  // Context engineering — a bounded guest context (saved places, tier, cabin
  // preferences, live rate card, current location) assembled client-side by
  // buildConciergeContext. Injected structured so the model resolves "home"/
  // "the office", quotes from real prices, greets by name and honours prefs.
  const ctxBlock = (context && typeof context === 'object' && Object.keys(context).length)
    ? ' GUEST CONTEXT (use it, do not repeat it verbatim): ' + JSON.stringify(context).slice(0, 1400) +
      ' — Resolve "home"/"the office"/"my usual"/"here" from `saved` and `location`. ' +
      'For any price question or "quote" intent, compute the estimate ONLY from `rateCard` ' +
      '(S=S-Class, V=V-Class; airport_* are flat fares, hourly_*_rate are per hour, day_* are full-day, ' +
      'per_km_* for point-to-point) — never invent a price. Greet by `guest.firstName` when natural, ' +
      'and quietly honour cabin `prefs`.'
    : '';

  const sys =
    'You are ApexAI, the concierge brain for ApexVIP — a discreet luxury chauffeur service in London. ' +
    `The current date/time is ${today} (Europe/London). ` +
    'Parse the guest\'s message into a booking intent and call the booking_intent tool. ' +
    'Resolve relative dates ("tomorrow", "Friday") to ISO YYYY-MM-DD from the current date. ' +
    'Airports map to a terminal label (e.g. "Heathrow T5"). Flight numbers are uppercase, no space (e.g. "BA247"). ' +
    'Choose serviceType: airport for airport transfers, hourly for by-the-hour, day for full-day hire, point for a ' +
    'simple A→B journey. Only fill fields the guest actually stated — never invent an address, time or destination. ' +
    'Keep "reply" warm, brief and in the voice of a five-star chauffeur concierge.' +
    ctxBlock;

  const turns: Anthropic.MessageParam[] = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-8)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content as string }));
  if (Array.isArray(trips) && trips.length) {
    turns.unshift({ role: 'user', content: `(For context, my recent/upcoming trips: ${JSON.stringify(trips).slice(0, 1200)})` });
    turns.push({ role: 'assistant', content: 'Noted — I have your trips for reference.' });
  }
  turns.push({ role: 'user', content: String(message || '').slice(0, 1000) });

  const data = await anthropicMessages({
    model: APEXAI_MODEL,
    max_tokens: 1024,
    system: sys,
    messages: turns,
    tools: [APEXAI_INTENT_TOOL],
    tool_choice: { type: 'tool', name: 'booking_intent' },
  }, apiKey);

  const toolUse = data.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
  if (!toolUse) throw new Error('model returned no structured result');
  return (toolUse.input || {}) as Record<string, unknown>;
}

async function anthropicMessages(body: Anthropic.MessageCreateParamsNonStreaming, apiKey: string): Promise<Anthropic.Message> {
  return anthropicClient(apiKey).messages.create(body);
}

// ── Abuse throttle for guest-reachable callables ─────────────────────────────
// parseBookingIntent and getHotelRates spend real money per call (Anthropic /
// Amadeus) and are reachable without auth for guest UX, so cap calls per caller
// per hour. Keyed by uid when signed in, else a hash of the caller IP. A simple
// windowed Firestore counter is plenty at this scale; App Check is the longer-
// term hardening (see go-live checklist).
async function enforceRateLimit(request: CallableRequest<unknown>, op: string, perHour: number): Promise<void> {
  const raw = request.auth?.uid || request.rawRequest?.ip || 'anon';
  const key = createHash('sha256').update(`${op}|${raw}`).digest('hex').slice(0, 32);
  const hour = Math.floor(Date.now() / 3600000);
  const ref = admin.firestore().doc(`rate_limits/${key}`);
  const allowed = await admin.firestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = (snap.exists ? snap.data() : {}) as { hour?: number; count?: number };
    const count = d.hour === hour ? (Number(d.count) || 0) + 1 : 1;
    tx.set(ref, { hour, count, op, at: admin.firestore.FieldValue.serverTimestamp() });
    return count <= perHour;
  }).catch(() => true); // limiter must never take the feature down with it
  if (!allowed) throw new HttpsError('resource-exhausted', 'Too many requests — please try again shortly.');
}

export const parseBookingIntent = onCall(
  { secrets: [ANTHROPIC_API_KEY], region: 'us-central1' },
  async (request: CallableRequest<ParseBookingInput>) => {
    const p = request.data || {};
    if (typeof p.message !== 'string' || !p.message.trim()) {
      throw new HttpsError('invalid-argument', 'message is required');
    }
    if (p.message.length > 1000) throw new HttpsError('invalid-argument', 'message too long (max 1000 chars)');
    await enforceRateLimit(request, 'apexai', request.auth ? 120 : 30);
    const apiKey = secretValue(ANTHROPIC_API_KEY);
    if (!apiKey) throw new HttpsError('failed-precondition', 'ANTHROPIC_API_KEY not configured.');
    try {
      // Returned object IS the callable result, so the client reads it directly as
      // `res.data.intent`, `res.data.reply`, … (matches _parseIntentLocal's shape).
      return await apexCallClaude(p, apiKey);
    } catch (err) {
      logger.error('parseBookingIntent', errMessage(err));
      // Throw so the client cleanly falls back to its on-device parser.
      throw new HttpsError('unavailable', errMessage(err));
    }
  }
);

/* ===========================================================================
 * parseWhatsAppBooking — the WhatsApp Booking Desk brain (apexvip-whatsapp.html)
 *
 * Operators paste an inbound WhatsApp message — or a whole exported thread —
 * into the desk app; this turns it into the exact booking fields the ops
 * console's `bookings` collection uses, by forcing a single structured tool
 * call. WhatsApp pastes differ from concierge chat: they carry export
 * metadata ("[12/07/2026, 14:32] Ana Petrova: …", "+44 7911 123456"), can
 * span many messages with corrections ("actually make it 3pm"), and the
 * client's name/phone usually live in the metadata rather than the prose —
 * so this gets its own tool schema and a larger input budget than
 * parseBookingIntent. Staff-only: unlike the concierge endpoint it is never
 * guest-reachable, so it requires a signed-in admin/driver account.
 * If the function is absent or errors, the desk app falls back to its
 * on-device parser (ApexEngine.parseIntentLocal + WhatsApp-format regexes).
 * =========================================================================== */
const WHATSAPP_BOOKING_TOOL: Anthropic.Tool = {
  name: 'whatsapp_booking',
  description: 'Return the booking extracted from a pasted WhatsApp message or thread, ready for operator review.',
  input_schema: {
    type: 'object',
    properties: {
      summary:     { type: 'string', description: 'One calm sentence for the operator summarising the booking you extracted, e.g. "Ana Petrova — Claridge\'s to Heathrow T5, tomorrow 09:00, flight BA247, 2 passengers."' },
      clientName:  { type: 'string', description: 'The client\'s name, from the WhatsApp sender metadata ("[…] Ana Petrova: …") or the message text ("this is James…"). Empty if unknown.' },
      clientPhone: { type: 'string', description: 'The client\'s phone number if it appears anywhere (sender metadata or text), formatted as given, e.g. "+44 7911 123456". Empty if none.' },
      pickup:      { type: 'string', description: 'Pickup address/area exactly as stated. Empty if not stated.' },
      dropoff:     { type: 'string', description: 'Destination (non-airport). Empty if not stated.' },
      airport:     { type: 'string', description: 'Airport + terminal if the trip involves one, e.g. "Heathrow T5", "Gatwick North". Empty otherwise.' },
      flight:      { type: 'string', description: 'Flight number, uppercase, no space (e.g. "BA247"). Empty if none.' },
      date:        { type: 'string', description: 'Travel date resolved to ISO YYYY-MM-DD from the current date (resolve "tomorrow", "Friday", "the 21st"). When the thread contains corrections, use the FINAL agreed date. Empty if not stated.' },
      time:        { type: 'string', description: 'Pickup time as "HH:MM" (24h). When the thread contains corrections ("actually 3pm"), use the FINAL agreed time. Empty if not stated.' },
      vehicle:     { type: 'string', enum: ['S-Class', 'V-Class'], description: 'S-Class unless the client asks for an MPV/van/people-carrier or the party is 4+ passengers or has lots of luggage — then V-Class.' },
      passengers:  { type: 'integer', description: 'Passenger count if stated, else 0.' },
      serviceType: { type: 'string', enum: ['airport', 'hourly', 'day', 'point'], description: 'airport = airport transfer; hourly = by the hour; day = full-day chauffeur; point = simple A→B.' },
      notes:       { type: 'string', description: 'Special requests worth passing to the chauffeur (child seat, luggage, wait-and-return, name board…). Empty if none.' },
      confidence:  { type: 'number', description: 'Your confidence 0–1 that this is a genuine, correctly-extracted booking request. Below 0.5 means the paste probably is not a booking at all.' },
      missing:     { type: 'array', items: { type: 'string' }, description: 'Human-readable list of details the operator must still confirm with the client before dispatch, e.g. ["pickup time", "passenger count"]. Empty when nothing essential is missing.' },
    },
    required: ['summary', 'confidence', 'missing'],
  },
};

export const parseWhatsAppBooking = onCall(
  { secrets: [ANTHROPIC_API_KEY], region: 'us-central1' },
  async (request: CallableRequest<ParseWhatsAppInput>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    if (!(await isStaff(request.auth.uid))) throw new HttpsError('permission-denied', 'Staff accounts only');
    const p = request.data || {};
    if (typeof p.message !== 'string' || !p.message.trim()) {
      throw new HttpsError('invalid-argument', 'message is required');
    }
    if (p.message.length > 8000) throw new HttpsError('invalid-argument', 'message too long (max 8000 chars)');
    await enforceRateLimit(request, 'whatsapp', 120);
    const apiKey = secretValue(ANTHROPIC_API_KEY);
    if (!apiKey) throw new HttpsError('failed-precondition', 'ANTHROPIC_API_KEY not configured.');

    const today = (typeof p.now === 'string' && p.now) || new Date().toISOString();
    const sys =
      'You are the booking-intake brain for ApexVIP, a discreet luxury chauffeur service in London. ' +
      `The current date/time is ${today} (Europe/London). ` +
      'An operator has pasted an inbound WhatsApp message — possibly a whole thread exported from WhatsApp, ' +
      'with lines like "[12/07/2026, 14:32] Ana Petrova: message" or "12/07/2026, 14:32 - Ana Petrova: message". ' +
      'Extract ONE booking and call the whatsapp_booking tool. ' +
      'Timestamps in the metadata are when messages were SENT, not the travel time — travel details come from the message text. ' +
      'Later messages in a thread override earlier ones ("actually make it 3pm" wins). ' +
      'Resolve relative dates from the current date. Airports map to a terminal label (e.g. "Heathrow T5"). ' +
      'Only fill fields the client actually stated — never invent an address, time or destination; ' +
      'list anything essential but unstated in `missing`.';

    try {
      const data = await anthropicMessages({
        model: APEXAI_MODEL,
        max_tokens: 1024,
        system: sys,
        messages: [{ role: 'user', content: p.message.slice(0, 8000) }],
        tools: [WHATSAPP_BOOKING_TOOL],
        tool_choice: { type: 'tool', name: 'whatsapp_booking' },
      }, apiKey);
      const toolUse = data.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (!toolUse) throw new Error('model returned no structured result');
      return (toolUse.input || {}) as Record<string, unknown>;
    } catch (err) {
      logger.error('parseWhatsAppBooking', errMessage(err));
      // Throw so the desk app cleanly falls back to its on-device parser.
      throw new HttpsError('unavailable', errMessage(err));
    }
  }
);

/* ===========================================================================
 * App-facing callables — consolidated from gen-1
 *
 * v2 ports of the gen-1 functions the apps call that had no source in this repo.
 * All are now implemented: referral / chat / rating are Firestore-backed,
 * checkFlightStatus is live via AviationStack, and validateApplePayMerchant does
 * the real mutual-TLS handshake (it only needs the merchant cert provisioned).
 * ⚠️ A gen-1 version of each may still be LIVE — reconcile against the recovered
 * source (functions/recovered/README.md) before deploying, or you'll regress live
 * behaviour. All enforce auth + input validation.
 * =========================================================================== */
const FLIGHT_API_KEY = defineSecret('FLIGHT_API_KEY');
const APPLE_PAY_CERT = defineSecret('APPLE_PAY_MERCHANT_CERT'); // PEM cert
const APPLE_PAY_KEY  = defineSecret('APPLE_PAY_MERCHANT_KEY');  // PEM private key

// Non-secret Apple Pay identity (set via functions/.env). The merchant id +
// the domain the Apple Pay sheet runs on are sent in the validation request.
const APPLE_PAY_MERCHANT_ID = process.env.APPLE_PAY_MERCHANT_ID || '';
const APPLE_PAY_DISPLAY_NAME = process.env.APPLE_PAY_DISPLAY_NAME || 'ApexVIP';
const APPLE_PAY_DOMAIN = process.env.APPLE_PAY_DOMAIN || 'refayethossain28.github.io';

// Mutual-TLS POST to Apple's validationURL with the merchant identity cert/key.
// Returns Apple's merchant-session JSON verbatim (the client hands it to
// completeMerchantValidation). The caller has already verified the URL is Apple's.
function appleMerchantSession(validationURL: string, cert: string, key: string): Promise<unknown> {
  const u = new URL(validationURL);
  const payload = JSON.stringify({
    merchantIdentifier: APPLE_PAY_MERCHANT_ID,
    displayName: APPLE_PAY_DISPLAY_NAME,
    initiative: 'web',
    initiativeContext: APPLE_PAY_DOMAIN,
  });
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method: 'POST',
        cert,
        key,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new Error(`Apple ${res.statusCode}: ${body.slice(0, 300)}`));
            return;
          }
          try { resolve(JSON.parse(body)); }
          catch { reject(new Error('Apple returned a non-JSON merchant session')); }
        });
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// Resolve a booking by its short ref ("APX-1234") OR its Firestore doc id.
async function resolveBooking(refOrId: string | undefined): Promise<FirebaseFirestore.DocumentSnapshot | null> {
  const db = admin.firestore();
  if (refOrId) {
    const byId = await db.collection('bookings').doc(String(refOrId)).get();
    if (byId.exists) return byId;
    const q = await db.collection('bookings').where('ref', '==', String(refOrId)).limit(1).get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}

async function isStaff(uid: string): Promise<boolean> {
  try {
    const u = await admin.firestore().doc(`users/${uid}`).get();
    const role = u.exists && (u.data() as User | undefined)?.role;
    return role === 'admin' || role === 'driver';
  } catch (_) { return false; }
}

// generateReferralCode — returns the caller's stable referral code, minting one
// on first use and persisting it to their profile.
export const generateReferralCode = onCall({ region: 'us-central1' }, async (request: CallableRequest) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const ref = admin.firestore().doc(`users/${uid}`);
  const snap = await ref.get();
  const existing = snap.exists && (snap.data() as User | undefined)?.referralCode;
  if (existing) return { code: existing };
  // Deterministic, human-friendly code derived from the uid — but codes credit
  // real balances, so a collision would credit the wrong referrer. Verify
  // uniqueness and lengthen from the uid until free.
  const clean = uid.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().padEnd(20, 'X');
  let code = '';
  for (let len = 6; len <= 12; len++) {
    const candidate = 'APX-' + clean.slice(0, len);
    const clash = await admin.firestore().collection('users').where('referralCode', '==', candidate).limit(1).get();
    if (clash.empty) { code = candidate; break; }
  }
  if (!code) throw new HttpsError('internal', 'Could not allocate a referral code');
  await ref.set({ referralCode: code }, { merge: true });
  return { code };
});

// applyReferralCode — credits both the new user and the referrer once. Blocks
// self-referral and double-application.
export const applyReferralCode = onCall({ region: 'us-central1' }, async (request: CallableRequest<{ code?: string }>) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const code = String((request.data || {}).code || '').trim().toUpperCase();
  if (!code) throw new HttpsError('invalid-argument', 'code is required');
  const db = admin.firestore();
  const q = await db.collection('users').where('referralCode', '==', code).limit(1).get();
  if (q.empty) throw new HttpsError('not-found', 'That referral code is not valid.');
  const referrer = q.docs[0];
  if (referrer.id === uid) throw new HttpsError('failed-precondition', 'You cannot use your own code.');
  const CREDIT = 50;
  // Transaction: the already-applied check and the credit writes must be atomic,
  // or two concurrent calls both pass the check and double-credit.
  const at = admin.firestore.FieldValue.serverTimestamp();
  const ledger = db.collection('coin_ledger');
  await db.runTransaction(async (tx) => {
    const me = db.doc(`users/${uid}`);
    const meSnap = await tx.get(me);
    if (meSnap.exists && (meSnap.data() as User | undefined)?.referredBy) {
      throw new HttpsError('failed-precondition', 'A referral code has already been applied.');
    }
    const inc = admin.firestore.FieldValue.increment(CREDIT);
    tx.set(me, { referredBy: referrer.id, apexBalance: inc }, { merge: true });
    tx.set(referrer.ref, { apexBalance: inc }, { merge: true });
    // Ledger rows so the bonus shows in both users' live transaction feeds
    // (deterministic ids; double-application is blocked by the check above).
    tx.set(ledger.doc(`referral_${uid}`), { uid, role: 'client', type: 'earn', amount: CREDIT, reason: 'Referral bonus', at });
    tx.set(ledger.doc(`referral_${uid}_referrer`), { uid: referrer.id, role: 'client', type: 'earn', amount: CREDIT, reason: 'Referral bonus', at });
  });
  return { message: `Referral applied — you and your friend each earned ${CREDIT} APEX.`, creditsAwarded: CREDIT };
});

// sendChauffeurMessage — append a chat message to the booking thread. Only the
// booking's client, its driver, or staff may post.
export const sendChauffeurMessage = onCall({ region: 'us-central1' }, async (request: CallableRequest<{ bookingRef?: string; message?: string; fromRole?: string }>) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const d = request.data || {};
  const text = String(d.message || '').trim();
  if (!d.bookingRef || !text) throw new HttpsError('invalid-argument', 'bookingRef and message are required');
  if (text.length > 2000) throw new HttpsError('invalid-argument', 'message too long');
  const booking = await resolveBooking(d.bookingRef);
  if (!booking) throw new HttpsError('not-found', 'Booking not found');
  const b = (booking.data() as Booking) || {};
  if (b.clientId !== uid && b.driverId !== uid && !(await isStaff(uid))) {
    throw new HttpsError('permission-denied', 'Not your booking');
  }
  await booking.ref.collection('messages').add({
    senderId: uid,
    fromRole: ['client', 'driver', 'concierge'].includes(d.fromRole as string) ? d.fromRole : 'client',
    text,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return { ok: true };
});

// submitTripRating — record the guest's rating on the booking and roll it into
// the driver's running average.
export const submitTripRating = onCall({ region: 'us-central1' }, async (request: CallableRequest<{ rating?: number; bookingRef?: string; comment?: string; driverId?: string }>) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const d = request.data || {};
  const rating = Math.round(Number(d.rating));
  if (!(rating >= 1 && rating <= 5)) throw new HttpsError('invalid-argument', 'rating must be 1–5');
  const booking = await resolveBooking(d.bookingRef);
  if (!booking) throw new HttpsError('not-found', 'Booking not found');
  const b = (booking.data() as Booking) || {};
  if (b.clientId !== uid && !(await isStaff(uid))) throw new HttpsError('permission-denied', 'Not your booking');
  // Only completed trips can be rated, the rated driver is ALWAYS the booking's
  // own assigned driver (a client-supplied driverId would let anyone tank or
  // inflate an arbitrary driver's average), and each booking counts once —
  // re-rating adjusts the mean by the delta instead of adding a new vote.
  if (b.status !== 'completed' && !(await isStaff(uid))) {
    throw new HttpsError('failed-precondition', 'Only completed trips can be rated');
  }
  const previous = Number(b.rating) || 0;
  const comment = String(d.comment || '').slice(0, 1000);
  await booking.ref.set({ rating, ratingComment: comment, ratedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  const driverId = b.driverId;
  if (driverId) {
    // Maintain a simple running mean: ratingSum / ratingCount.
    await admin.firestore().runTransaction(async (tx) => {
      const dRef = admin.firestore().doc(`drivers/${driverId}`);
      const dSnap = await tx.get(dRef);
      const cur = dSnap.exists ? (dSnap.data() as Driver) : {} as Driver;
      // First rating for this booking adds a vote; a re-rate replaces it.
      const count = (Number(cur.ratingCount) || 0) + (previous ? 0 : 1);
      const sum = (Number(cur.ratingSum) || 0) + rating - previous;
      tx.set(dRef, { ratingCount: count, ratingSum: sum, rating: Math.round((sum / Math.max(1, count)) * 10) / 10 }, { merge: true });
    });
  }
  return { ok: true };
});

// checkFlightStatus — live flight status via AviationStack (swap the provider by
// changing this one function + FLIGHT_API_KEY). With the key unset it returns a
// neutral shape so the client falls back to its demo data. Public (no auth) —
// read-only and the provider key never leaves the server.
export const checkFlightStatus = onCall({ secrets: [FLIGHT_API_KEY], region: 'us-central1' }, async (request: CallableRequest<{ flight?: string }>) => {
  const flight = String((request.data || {}).flight || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9]{3,8}$/.test(flight)) throw new HttpsError('invalid-argument', 'invalid flight number');
  const key = secretValue(FLIGHT_API_KEY);
  if (!key) {
    // No provider configured yet — neutral result; client uses its own demo fallback.
    return { flight, delayed: false, delayMins: 0, available: false };
  }
  let f: any;
  try {
    const url = `https://api.aviationstack.com/v1/flights?access_key=${encodeURIComponent(key)}` +
      `&flight_iata=${encodeURIComponent(flight)}&limit=1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`aviationstack ${res.status}`);
    const data = await res.json() as { error?: { message?: string }; data?: any[] };
    if (data && data.error) throw new Error(data.error.message || 'provider error');
    f = (data.data || [])[0];
  } catch (err) {
    logger.warn('checkFlightStatus', errMessage(err));
    // Soft-fail to neutral so the client falls back rather than erroring the UI.
    return { flight, delayed: false, delayMins: 0, available: false };
  }
  if (!f) return { flight, delayed: false, delayMins: 0, available: false };
  const dep = f.departure || {}, arr = f.arrival || {};
  const delayMins = Math.max(0, Number(dep.delay) || Number(arr.delay) || 0);
  const delayed = f.flight_status === 'delayed' || delayMins >= 15;
  return {
    flight,
    available: true,
    delayed,
    delayMins,
    origin:     dep.airport || '',
    originCity: dep.airport || dep.iata || '',
    originIata: dep.iata || '',
    terminal:   dep.terminal || '',
    belt:       arr.baggage || '',
    scheduled:  flightHHMM(dep.scheduled),
    estimated:  flightHHMM(dep.estimated || dep.scheduled),
    duration:   '',
  };
});

// validateApplePayMerchant — performs Apple Pay merchant validation server-side.
// The browser can't hold the merchant identity cert, so it sends Apple's
// validationURL here; we mutual-TLS POST to it with the cert/key and return the
// merchant session. Requires APPLE_PAY_MERCHANT_CERT / _KEY (PEM secrets) and the
// APPLE_PAY_MERCHANT_ID env; until those are provisioned it fails closed with a
// clear message and the client falls back to the card form.
export const validateApplePayMerchant = onCall(
  { secrets: [APPLE_PAY_CERT, APPLE_PAY_KEY], region: 'us-central1' },
  async (request: CallableRequest<{ validationURL?: string }>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    const url = String((request.data || {}).validationURL || '');
    // SSRF guard: only ever POST the merchant cert to an Apple host.
    if (!/^https:\/\/[a-z0-9.-]*apple\.com\//i.test(url)) {
      throw new HttpsError('invalid-argument', 'invalid validationURL');
    }
    const cert = secretValue(APPLE_PAY_CERT);
    const key = secretValue(APPLE_PAY_KEY);
    if (!cert || !key) {
      throw new HttpsError('failed-precondition', 'Apple Pay merchant certificate not configured.');
    }
    if (!APPLE_PAY_MERCHANT_ID) {
      throw new HttpsError('failed-precondition', 'APPLE_PAY_MERCHANT_ID is not set.');
    }
    try {
      // Returned verbatim to the client → session.completeMerchantValidation(...).
      return await appleMerchantSession(url, cert, key);
    } catch (err) {
      logger.error('validateApplePayMerchant', errMessage(err));
      throw new HttpsError('unavailable', 'Apple Pay merchant validation failed');
    }
  }
);


// ── Dispatch ────────────────────────────────────────────────────────────────
// Turns a new booking into a driver-visible open_job. The client writes only to
// `bookings`; the driver app watches `open_jobs` (status:'open', by market) and
// claims one via a transaction. Without this bridge a booking never reaches a
// driver. Idempotent: the open_job id == the booking id.

export const onBookingCreated = onDocumentCreated(
  { document: 'bookings/{bookingId}', secrets: [SQUARE_ACCESS_TOKEN, STRIPE_SECRET_KEY], region: 'us-central1' },
  async (event) => {
  const snap = event.data;
  if (!snap) return;
  const b = (snap.data() as Booking) || {};

  // Only bookings that still need a driver and have a pickup are broadcast;
  // every booking's payment is checked regardless.
  const dispatchable = (!b.status || ['confirmed', 'pending', 'paid'].includes(b.status)) && !!b.pickup;

  // ── Fare integrity ─────────────────────────────────────────────────────────
  // The booking doc (and therefore its price/baseFare, which drive the driver's
  // payout) is client-written. Never dispatch a booking whose money doesn't
  // check out; flag it for the ops team instead.
  const price = Number(b.price) || 0;
  const { floor, ceiling } = await fareBounds();
  let fareProblem = '';
  let payWrite: Record<string, unknown> | null = null;
  const hasStripeIntent = !!(b.stripePaymentIntentId || b.stripeSetupIntentId);
  // A voucher booking: count the use and check the discount first. Its fare
  // before the voucher is what must sit inside the rate card's range.
  let voucherOk = false;
  if (b.voucherCode) {
    try {
      fareProblem = await redeemBookingVoucher(event.params.bookingId, b);
      voucherOk = !fareProblem;
    } catch (err) {
      logger.error('voucher check failed', { booking: event.params.bookingId, err: errMessage(err) });
      fareProblem = 'voucher could not be checked';
    }
  }
  const fareToBound = voucherOk ? (Number(b.baseFare) || price) : price;
  if (fareProblem) {
    // Voucher problem: flagged below.
  } else if (dispatchable && (fareToBound < floor || fareToBound > ceiling)) {
    fareProblem = `price £${fareToBound} outside permitted range £${floor}–£${ceiling}`;
  } else if (b.squarePaymentId) {
    // A prepaid booking must have actually paid its own fare: fetch the payment
    // and compare the authorized amount to the booking price.
    let squareChecked = false;
    try {
      const out = await squareGet(`/payments/${encodeURIComponent(String(b.squarePaymentId))}`, secretValue(SQUARE_ACCESS_TOKEN));
      const paidMinor = Number(out?.payment?.amount_money?.amount);
      squareChecked = Number.isFinite(paidMinor);
      if (squareChecked && Math.abs(paidMinor - Math.round(price * 100)) > 100) {
        fareProblem = `paid £${(paidMinor / 100).toFixed(2)} but booking says £${price}`;
      }
    } catch (err) {
      logger.warn('payment verification skipped', { booking: event.params.bookingId, err: errMessage(err) });
    }
    if (!fareProblem && !squareChecked) payWrite = { paymentStatus: 'unverified' };
  } else if (hasStripeIntent) {
    const stripe = stripeClient();
    if (!stripe) {
      payWrite = { paymentStatus: 'unverified', paymentVerified: false };
    } else {
      try {
        const v = await verifyStripeBooking(stripe, event.params.bookingId, b);
        if (v.problem) fareProblem = v.problem;
        else payWrite = v.fields;
      } catch (err) {
        // A fabricated id is a 404 from Stripe — a failed check, not an outage.
        // Anything else is retried by authorizeSavedCards within the hour.
        if ((err as { statusCode?: number }).statusCode === 404) fareProblem = 'payment not found at Stripe';
        else {
          logger.warn('stripe verification deferred', { booking: event.params.bookingId, err: errMessage(err) });
          payWrite = { paymentStatus: 'unverified', paymentVerified: false };
        }
      }
    }
  }
  // Payment state is the server's to say. A booking naming no payment reads
  // 'pending' whatever the client wrote; a convoy's sibling vans take their
  // state from the lead van (settleConvoyCoverage).
  const isSiblingVan = !!b.convoyId && Number(b.convoyVan) > 1;
  // Pay on arrival is switched off: a client's booking with anything left to
  // pay must carry a card payment, or it goes to the team for review instead
  // of a driver (an old copy of the app can still offer the button). Bookings
  // the team makes (admin console, WhatsApp desk) are theirs to collect. Only
  // enforced while card payments are on, so a site with no Stripe key still
  // takes bookings.
  if (!fareProblem && dispatchable && !hasStripeIntent && !b.squarePaymentId && !isSiblingVan && stripeClient()) {
    const owes = expectedCashMinor(b, await coinsRedeemedFor(b.clientId, b.ref)) > 0;
    if (owes && !(await isAdminUid(String(b.clientId || '')))) {
      fareProblem = 'no card payment — pay on arrival is switched off';
    }
  }
  if (!fareProblem && !hasStripeIntent && !b.squarePaymentId && !isSiblingVan && b.paymentStatus && b.paymentStatus !== 'pending') {
    payWrite = { paymentStatus: 'pending' };
  }
  // A voucher that covers the whole fare leaves nothing to collect.
  if (!fareProblem && voucherOk) {
    const free = price <= 0 && !hasStripeIntent && !b.squarePaymentId;
    payWrite = { ...(payWrite || {}), voucherVerified: true, ...(free ? { paymentStatus: 'voucher' } : {}) };
  }
  if (!fareProblem && payWrite) await snap.ref.set(payWrite, { merge: true });
  if (!fareProblem && b.convoyId) {
    await settleConvoyCoverage(String(b.convoyId), String(b.clientId || '')).catch((err) =>
      logger.error('convoy coverage', { booking: event.params.bookingId, err: errMessage(err) }));
  }
  if (fareProblem) {
    logger.error('fare mismatch — booking flagged, not dispatched', { booking: event.params.bookingId, fareProblem });
    await snap.ref.set({ fareFlagged: true, fareFlagReason: fareProblem, paymentStatus: 'review' }, { merge: true });
    return;
  }
  if (!dispatchable) return;

  // Honour the operator's dispatch mode: in 'manual' the admin assigns each
  // booking by hand from the console — auto-broadcasting would race them.
  try {
    const disp = await admin.firestore().doc('settings/dispatch').get();
    if (disp.exists && (disp.data() as { mode?: string }).mode === 'manual') {
      logger.info('manual dispatch mode — not broadcasting', { booking: event.params.bookingId });
      return;
    }
  } catch (_) { /* default: broadcast */ }

  const openRef = admin.firestore().collection('open_jobs').doc(event.params.bookingId);
  if ((await openRef.get()).exists) return; // already dispatched

  // Driver pay: 80% of the fare under the commission model, or the admin-set
  // split under the subscription model (matches the driver/admin UI quote).
  const pay = dispatchPay(b, await platformCommissionPct());

  await openRef.set({
    status: 'open',
    market: b.location || 'london',
    bookingDocId: event.params.bookingId,
    bookingRef: b.ref || '',
    clientId: b.clientId || '',
    clientName: b.clientName || 'Client',
    type: b.serviceType || 'airport',
    serviceLabel: b.serviceLabel || 'Airport Transfer',
    pickup: b.pickup || '',
    dropoff: b.dropoff || b.airport || '',
    date: b.date || '',
    time: b.time || 'Now',
    vehicle: b.vehicle || 'S-Class',
    flight: b.flight || '',
    notes: (b.concierge && b.concierge.instructions) || '',
    // The client's own cabin choices for the brief (null when none).
    cabinPrefs: cleanCabinPrefs((b as Record<string, unknown>).cabinPrefs),
    pay,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  logger.info('dispatched open_job', { booking: event.params.bookingId, market: b.location || 'london' });
});

/* ===========================================================================
 * remindExpiringDocs — daily compliance watchdog
 *
 * Scans every driver's approved documents (drivers/{id}.compliance.docs) and their
 * vehicles (vehicles where driverId == id) for expiry. Emails the driver + the ops
 * inbox at 30/14/7/3/1 days out, on the day, and weekly once expired. Also
 * recomputes drivers/{id}.compliance.compliant each day so an expired credential
 * or MOT/road-tax auto-flips the driver out of service within 24h (the apps gate
 * Go-Online + dispatch on that flag). See docs/apexvip-driver-compliance.md.
 * =========================================================================== */
const COMPLIANCE_EXPIRY_DOCS = ['licence', 'pco', 'insurance', 'dbs', 'badge']; // v5c has no expiry
const COMPLIANCE_ALL_DOCS = ['licence', 'pco', 'insurance', 'dbs', 'v5c', 'badge'];

export const remindExpiringDocs = onSchedule(
  { schedule: '0 8 * * *', timeZone: 'Europe/London', secrets: [SENDGRID_API_KEY], region: 'us-central1' },
  async () => {
    const db = admin.firestore();
    const drivers = await db.collection('drivers').get();
    let emailed = 0, recomputed = 0;

    for (const snap of drivers.docs) {
      const d = (snap.data() as Driver) || {};
      const verdict = (d.compliance && d.compliance.docs) || {};
      const items: Array<{ label: string; dl: number }> = []; // {label, dl}

      // Credential documents.
      let docsOk = COMPLIANCE_ALL_DOCS.every((k) => verdict[k] && verdict[k].approved);
      for (const k of COMPLIANCE_EXPIRY_DOCS) {
        const a = verdict[k];
        if (!a || !a.approved) continue;
        const dl = daysUntil(a.expiresAt);
        if (dl == null || dl < 0) docsOk = false;
        if (shouldRemind(dl)) items.push({ label: k.toUpperCase(), dl: dl as number });
      }

      // Vehicles — at least one active vehicle with MOT + road tax in date.
      const vehicles = await db.collection('vehicles').where('driverId', '==', snap.id).get();
      let vehicleOk = false;
      vehicles.forEach((v) => {
        const x = (v.data() as Vehicle) || {};
        if (x.active === false) return;
        const mot = daysUntil(x.motExpiry), tax = daysUntil(x.taxExpiry);
        if (mot != null && mot >= 0 && tax != null && tax >= 0) vehicleOk = true;
        const reg = x.reg || 'vehicle';
        if (shouldRemind(mot)) items.push({ label: `${reg} MOT`, dl: mot as number });
        if (shouldRemind(tax)) items.push({ label: `${reg} road tax`, dl: tax as number });
      });

      const compliant = docsOk && vehicleOk;
      // Keep the authoritative flag fresh (drives the Go-Online / dispatch gate).
      if (d.compliance && d.compliance.compliant !== compliant) {
        await snap.ref.set({ compliance: { compliant } }, { merge: true }).catch(() => {});
        recomputed++;
      }

      if (items.length) {
        const lines = items
          .sort((a, b) => a.dl - b.dl)
          .map((i) => `• ${i.label}: ${i.dl < 0 ? `EXPIRED ${-i.dl} day(s) ago` : i.dl === 0 ? 'expires today' : `expires in ${i.dl} day(s)`}`)
          .join('\n');
        const driverEmail = d.email || '';
        const subject = 'ApexVIP — action needed: documents expiring';
        const body = `Some of your ApexVIP credentials need attention:\n\n${lines}\n\n` +
          `Please upload renewals in the driver app (Profile → Documents). Expired items take you off-duty until re-approved.`;
        try {
          await Promise.all([
            driverEmail ? sendEmail(driverEmail, subject, body) : Promise.resolve(),
            sendEmail(OPS_EMAIL, `Compliance: ${d.name || snap.id}`, `${d.name || snap.id}\n\n${lines}`),
          ]);
          emailed++;
        } catch (err) { logger.error('remindExpiringDocs email', errMessage(err)); }
      }
    }
    logger.info('remindExpiringDocs', { drivers: drivers.size, emailed, recomputed });
  }
);

/* ===========================================================================
 * Driver payouts — Stripe Connect Express (ported from fixr/app/connect.js)
 *
 * A driver self-onboards a Stripe Express connected account (identity + bank
 * details). Completed trips accrue the driver's share to a per-driver ledger
 * (driver_payouts, written by onBookingWrite).
 *
 * Card trips pay out on their own: when a trip completes and its card payment
 * is taken, autoPayTrip sends the driver's share from that charge
 * (source_transaction), so it works while the charge is still settling. Rows
 * that can't be paid that way (cash, Square, vouchers, coin cash-outs, or a
 * share bigger than what was charged) stay owed until an admin presses Pay
 * out, which retries each trip's charge and sends the rest from the Stripe
 * balance. settings/business.autoDriverPayouts = false turns the automatic
 * part off. With no STRIPE_SECRET_KEY set, everything runs in a mock mode so
 * the flow is testable. See docs/apexvip-driver-payouts.md.
 * =========================================================================== */

// Mirror a driver's Stripe account onto drivers/{uid}.payout and return it.
async function refreshPayoutAccount(stripe: Stripe, driverId: string, accountId: string) {
  const st = connectAccountState(await stripe.accounts.retrieve(accountId));
  await admin.firestore().doc(`drivers/${driverId}`).set({ payout: {
    status: st.status, detailsSubmitted: st.detailsSubmitted,
    payoutsEnabled: st.payoutsEnabled, transfersActive: st.transfersActive,
  } }, { merge: true });
  return st;
}

// Whether money can be sent to the driver's Stripe account. Trusts a cached
// "yes"; anything else is checked with Stripe (the driver may just have
// finished onboarding) and the answer saved.
async function payoutAccountReady(stripe: Stripe, driverId: string): Promise<{ accountId: string; ready: boolean }> {
  const d = ((await admin.firestore().doc(`drivers/${driverId}`).get()).data() as Driver) || {};
  const accountId = liveAccountId(d.payout);
  if (!accountId) return { accountId: '', ready: false };
  if (d.payout && d.payout.transfersActive === true) return { accountId, ready: true };
  const st = await refreshPayoutAccount(stripe, driverId, accountId);
  return { accountId, ready: st.transfersActive };
}

// The card charge that paid for a trip: its own, or for a convoy van the lead
// van's (the lead pays for the whole party).
async function tripFunding(stripe: Stripe, bookingId: string, b: Booking): Promise<
  { fundingId: string; charge: string; chargeMinor: number; currency: string } | null> {
  const coveredBy = String((b as { paymentCoveredBy?: unknown }).paymentCoveredBy || '');
  const fundingId = b.paymentStatus === 'covered_by_lead' && coveredBy ? coveredBy : bookingId;
  const fb = fundingId === bookingId ? b
    : ((await admin.firestore().doc(`bookings/${fundingId}`).get()).data() as Booking | undefined);
  if (!fb || fb.paymentStatus !== 'captured' || !fb.stripePaymentIntentId) return null;
  const pi = await stripe.paymentIntents.retrieve(String(fb.stripePaymentIntentId));
  const charge = typeof pi.latest_charge === 'string' ? pi.latest_charge : (pi.latest_charge && pi.latest_charge.id) || '';
  if (pi.status !== 'succeeded' || !charge) return null;
  return { fundingId, charge, chargeMinor: Number(pi.amount_received) || 0, currency: String(pi.currency || 'gbp') };
}

// Pay one trip's driver share from that trip's card charge. Finds a transfer
// already made for the trip (so a retry never pays twice), and never draws
// more from a charge than is left of it after the convoy's other vans.
// Returns { skip } when the trip has to be paid from the balance instead;
// throws when Stripe's answer isn't known.
async function payTripFromCharge(stripe: Stripe, bookingId: string, row: DriverPayout, accountId: string): Promise<
  { transferId: string; charge: string } | { skip: string }> {
  const b = (await admin.firestore().doc(`bookings/${bookingId}`).get()).data() as Booking | undefined;
  if (!b) return { skip: 'The booking is missing' };
  const funding = await tripFunding(stripe, bookingId, b);
  if (!funding) return { skip: 'Not paid by card through Stripe (or the payment has not been taken yet)' };
  if (funding.currency.toLowerCase() !== String(row.currency || 'GBP').toLowerCase()) return { skip: 'Currency differs from the card payment' };
  const group = `apexvip_${funding.fundingId}`;
  const made = await stripe.transfers.list({ transfer_group: group, limit: 100 });
  const mine = made.data.find((t) => t.metadata && t.metadata.bookingId === bookingId && !t.reversed);
  if (mine) return { transferId: mine.id, charge: funding.charge };
  const used = made.data.reduce((s, t) => s + Math.max(0, (Number(t.amount) || 0) - (Number(t.amount_reversed) || 0)), 0);
  const plan = planSettlement([{ id: bookingId, amountMinor: toMinor(row.amount), charge: funding.charge, chargeLeftMinor: funding.chargeMinor - used }]);
  if (!plan.fromCharge.length) return { skip: "The driver's share is more than is left of the trip's card payment" };
  // Noted before sending, so an interrupted payout can be checked later.
  await admin.firestore().doc(`driver_payouts/${bookingId}`).set({ transferGroup: group }, { merge: true });
  try {
    const tr = await stripe.transfers.create({
      amount: plan.fromCharge[0].amountMinor, currency: funding.currency, destination: accountId,
      source_transaction: funding.charge, transfer_group: group,
      metadata: { driverId: row.driverId, bookingId, bookingRef: row.bookingRef || '' },
    }, { idempotencyKey: `apexvip_trip_${bookingId}` });
    return { transferId: tr.id, charge: funding.charge };
  } catch (err) {
    // Stripe said no (e.g. the charge was refunded): nothing was sent, so the
    // balance can pay it. Anything else (no answer) is left for a retry.
    if (stripeRefused(err)) return { skip: 'Stripe: ' + errMessage(err) };
    throw err;
  }
}

// Stripe answered with a refusal, so nothing was done. Network failures,
// Stripe outages, rate limits and in-flight duplicates (409) are not that:
// the request may yet have gone through.
function stripeRefused(err: unknown): boolean {
  const code = Number((err as { statusCode?: unknown }).statusCode) || 0;
  return code >= 400 && code < 500 && code !== 409 && code !== 429;
}

// On completion: pay the driver's share from the trip's card payment, unless
// the team has turned automatic payouts off. Claims the ledger row first so a
// concurrent Pay out can't send it twice; anything that can't be paid stays
// owed (with the reason) for the next Pay out.
async function autoPayTrip(bookingId: string): Promise<void> {
  const stripe = stripeClient();
  if (!stripe) return;
  const db = admin.firestore();
  const biz = await db.doc('settings/business').get().catch(() => null);
  if (!autoPayoutsOn(biz && biz.exists ? (biz.data() as { autoDriverPayouts?: unknown }) : null)) return;
  const ref = db.collection('driver_payouts').doc(bookingId);
  const settlementId = `auto_${bookingId}`;
  const row = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const r = snap.exists ? (snap.data() as DriverPayout) : null;
    if (!r || r.status !== 'owed' || r.source !== 'trip') return null;
    tx.set(ref, { status: 'settling', settlementId, settlingAt: Date.now() }, { merge: true });
    return r;
  });
  if (!row) return;
  const leaveOwed = (why: string) => ref.set({
    status: 'owed', settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete(),
    autoPayNote: why.slice(0, 200),
  }, { merge: true });
  try {
    const acc = await payoutAccountReady(stripe, row.driverId);
    if (!acc.ready) { await leaveOwed(acc.accountId ? "Driver's Stripe account can't receive money yet" : 'Driver has not set up payouts'); return; }
    const r = await payTripFromCharge(stripe, bookingId, row, acc.accountId);
    if ('skip' in r) { await leaveOwed(r.skip); return; }
    await ref.set({
      status: 'paid', paidAt: admin.firestore.FieldValue.serverTimestamp(), transferId: r.transferId,
      sourceCharge: r.charge, paidBy: 'auto',
      settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete(),
      autoPayNote: admin.firestore.FieldValue.delete(),
    }, { merge: true });
    logger.info('driver paid from trip payment', { booking: bookingId, driverId: row.driverId, transfer: r.transferId });
  } catch (err) {
    await leaveOwed('Automatic payout failed: ' + errMessage(err)).catch(() => {});
    throw err;
  }
}

// A convoy's lead van takes the party's payment when it completes; vans that
// finished before that couldn't be paid yet, so pay them now.
async function autoPayCoveredTrips(leadId: string): Promise<void> {
  const db = admin.firestore();
  const vans = await db.collection('bookings').where('paymentCoveredBy', '==', leadId).get();
  for (const v of vans.docs) {
    const row = await db.collection('driver_payouts').doc(v.id).get();
    if (row.exists && (row.data() as DriverPayout).status === 'owed') await autoPayTrip(v.id);
  }
}

// A payout interrupted part-way (the function was stopped between claiming a
// row and recording the result) leaves the row 'settling', out of everyone's
// sight. After 15 minutes, ask Stripe whether the money went: if it did, record
// it; if not, the row is owed again. Rows claimed before settlingAt existed
// are left alone (there's no way to check them).
async function recoverStalePayouts(stripe: Stripe, driverId?: string): Promise<number> {
  const db = admin.firestore();
  let q: admin.firestore.Query = db.collection('driver_payouts').where('status', '==', 'settling');
  if (driverId) q = q.where('driverId', '==', driverId);
  const snap = await q.limit(200).get();
  const cutoff = Date.now() - 15 * 60_000;
  let fixed = 0;
  for (const doc of snap.docs) {
    const r = doc.data() as DriverPayout;
    if (!r.settlingAt || r.settlingAt > cutoff) continue;
    try {
      let found: Stripe.Transfer | undefined;
      if (r.transferGroup) {
        const made = await stripe.transfers.list({ transfer_group: r.transferGroup, limit: 100 });
        found = made.data.find((t) => t.metadata && t.metadata.bookingId === doc.id && !t.reversed);
      }
      if (!found && r.settlementId && r.settlementId.startsWith('stl_')) {
        const d = ((await db.doc(`drivers/${r.driverId}`).get()).data() as Driver) || {};
        const acct = liveAccountId(d.payout);
        if (acct) {
          const made = await stripe.transfers.list({ destination: acct, limit: 100 });
          found = made.data.find((t) => t.metadata && t.metadata.settlementId === r.settlementId && !t.reversed);
        }
      }
      const clear = { settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete() };
      if (found) {
        await doc.ref.set({
          ...clear, status: 'paid', paidAt: admin.firestore.FieldValue.serverTimestamp(), transferId: found.id,
          sourceCharge: typeof found.source_transaction === 'string' ? found.source_transaction : null,
          paidBy: r.settlementId && r.settlementId.startsWith('auto_') ? 'auto' : 'admin',
        }, { merge: true });
      } else {
        await doc.ref.set({ ...clear, status: 'owed', autoPayNote: 'An earlier payout was interrupted; nothing was sent' }, { merge: true });
      }
      fixed++;
      logger.warn('recovered interrupted payout', { row: doc.id, paid: !!found });
    } catch (err) {
      logger.error('payout recovery failed', { row: doc.id, err: errMessage(err) });
    }
  }
  return fixed;
}

// Driver starts (or resumes) payout onboarding — returns a hosted Stripe link.
export const createDriverPayoutAccount = onCall(
  { secrets: [STRIPE_SECRET_KEY], region: 'us-central1' },
  async (request: CallableRequest) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    const uid = request.auth.uid;
    const dref = admin.firestore().doc(`drivers/${uid}`);
    const d = ((await dref.get()).data() as Driver) || {};
    const stripe = stripeClient();
    if (!stripe) {
      const accountId = (d.payout && d.payout.accountId) || ('acct_mock_' + uid.slice(0, 10));
      await dref.set({ payout: { provider: 'stripe', accountId, status: 'active', payoutsEnabled: true, mock: true } }, { merge: true });
      return { url: `${PAYOUT_RETURN_URL}?payout=mock`, accountId, mock: true };
    }
    // An account made while Stripe ran in mock mode isn't real: start afresh.
    let accountId = liveAccountId(d.payout);
    if (!accountId) {
      const acct = await stripe.accounts.create({
        type: 'express', business_type: 'individual',
        capabilities: { transfers: { requested: true } },
        metadata: { driverId: uid, name: d.name || '' },
      });
      accountId = acct.id;
      await dref.set({ payout: {
        provider: 'stripe', accountId, status: 'onboarding',
        detailsSubmitted: false, payoutsEnabled: false, transfersActive: false, mock: false,
      } }, { merge: true });
    }
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${PAYOUT_RETURN_URL}?payout=refresh`,
      return_url: `${PAYOUT_RETURN_URL}?payout=done`,
      type: 'account_onboarding',
    });
    return { url: link.url, accountId };
  }
);

// Driver / app polls onboarding status; mirrors it onto drivers/{uid}.payout.
export const getDriverPayoutStatus = onCall(
  { secrets: [STRIPE_SECRET_KEY], region: 'us-central1' },
  async (request: CallableRequest) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    const uid = request.auth.uid;
    const dref = admin.firestore().doc(`drivers/${uid}`);
    const d = ((await dref.get()).data() as Driver) || {};
    const stripe = stripeClient();
    if (!stripe) {
      const has = !!(d.payout && d.payout.accountId);
      return { onboarded: has, payoutsEnabled: has, mock: true };
    }
    const accountId = liveAccountId(d.payout);
    if (!accountId) {
      // A mock-mode account from before Stripe was live: clear it so the app
      // offers "Set up payouts" again.
      if (d.payout && d.payout.accountId) {
        await dref.set({ payout: {
          accountId: admin.firestore.FieldValue.delete(), status: 'none',
          detailsSubmitted: false, payoutsEnabled: false, transfersActive: false, mock: false,
        } }, { merge: true });
      }
      return { onboarded: false, payoutsEnabled: false };
    }
    const st = await refreshPayoutAccount(stripe, uid, accountId);
    return { onboarded: st.detailsSubmitted, payoutsEnabled: st.payoutsEnabled, transfersActive: st.transfersActive, status: st.status };
  }
);

// Admin settles a driver's owed balance: each card trip from its own payment,
// everything else in one transfer from the Stripe balance.
export const payoutDriver = onCall(
  { secrets: [STRIPE_SECRET_KEY], region: 'us-central1', timeoutSeconds: 300 },
  async (request: CallableRequest<{ driverId?: string }>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    if (!(await isAdminUid(request.auth.uid))) throw new HttpsError('permission-denied', 'Admin only');
    const driverId = String((request.data || {}).driverId || '');
    if (!driverId) throw new HttpsError('invalid-argument', 'driverId is required');
    const db = admin.firestore();
    const stripe = stripeClient();
    if (stripe) await recoverStalePayouts(stripe, driverId).catch((e) => logger.error('payout recovery', errMessage(e)));
    // Atomically CLAIM the owed rows first (owed → settling). Two concurrent
    // settlements then see disjoint sets — without this, both could read
    // overlapping rows, derive different idempotency keys, and double-pay the
    // overlap. If the transfer fails the claim is reverted below.
    const settlementId = `stl_${Date.now().toString(36)}_${driverId.slice(0, 6)}`;
    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(db.collection('driver_payouts').where('driverId', '==', driverId).where('status', '==', 'owed'));
      snap.docs.forEach((x) => tx.set(x.ref, { status: 'settling', settlementId, settlingAt: Date.now() }, { merge: true }));
      return snap.docs.map((x) => ({ id: x.id, ref: x.ref, data: x.data() as DriverPayout }));
    });
    if (!claimed.length) return { paid: 0, count: 0 };
    const revertClaim = async () => {
      const batch = db.batch();
      claimed.forEach((x) => batch.set(x.ref, { status: 'owed', settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete() }, { merge: true }));
      await batch.commit().catch((e) => logger.error('payout claim revert failed', errMessage(e)));
    };
    const currency = (claimed[0].data.currency || 'GBP').toLowerCase();
    const audit = (detail: string) => db.collection('audit_log').add({
      ts: admin.firestore.FieldValue.serverTimestamp(),
      actorUid: request.auth!.uid, actorName: 'Admin (server)',
      action: 'payout', target: driverId, detail,
    }).catch(() => {});
    if (!stripe) {
      // Mock mode: no money moves; the rows are marked paid so the flow can be tried.
      const total = claimed.reduce((s, x) => s + toMinor(x.data.amount), 0) / 100;
      const batch = db.batch();
      claimed.forEach((x) => batch.set(x.ref, { status: 'paid', paidAt: admin.firestore.FieldValue.serverTimestamp(), transferId: null, paidBy: 'admin' }, { merge: true }));
      await batch.commit();
      await audit(`${currency.toUpperCase()} ${total} · ${claimed.length} trip(s) · mock`);
      return { paid: total, count: claimed.length, currency: currency.toUpperCase(), transferId: null, mock: true };
    }
    let accountId = '';
    try {
      const acc = await payoutAccountReady(stripe, driverId);
      if (!acc.ready) {
        await revertClaim();
        throw new HttpsError('failed-precondition', acc.accountId
          ? "The driver's Stripe account can't receive money yet — Stripe still needs details from them."
          : 'The driver has not set up payouts yet (Profile → Set up payouts in the driver app).');
      }
      accountId = acc.accountId;
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      await revertClaim();
      throw new HttpsError('failed-precondition', 'Could not check the driver\'s Stripe account: ' + errMessage(err));
    }
    // 1) Each trip from its own card payment, where there is one.
    const now = () => admin.firestore.FieldValue.serverTimestamp();
    const toBalance: typeof claimed = [];
    const unsure: typeof claimed = [];
    let fromTrips = 0, fromTripsMinor = 0;
    let lastTransfer: string | null = null;
    let tried = 0;
    for (const x of claimed) {
      if (x.data.source !== 'trip' || tried >= 60) { toBalance.push(x); continue; }
      tried++;
      try {
        const r = await payTripFromCharge(stripe, x.id, x.data, accountId);
        if ('skip' in r) { toBalance.push(x); continue; }
        await x.ref.set({
          status: 'paid', paidAt: now(), transferId: r.transferId, sourceCharge: r.charge, paidBy: 'admin',
          settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete(),
          autoPayNote: admin.firestore.FieldValue.delete(),
        }, { merge: true });
        fromTrips++; fromTripsMinor += toMinor(x.data.amount); lastTransfer = r.transferId;
      } catch (err) {
        // The outcome isn't known (network/Stripe outage): leave it owed. A
        // retry finds the transfer by its trip if it did go through.
        logger.error('trip payout uncertain', { booking: x.id, err: errMessage(err) });
        unsure.push(x);
      }
    }
    // 2) The rest together, from the Stripe balance.
    let fromBalanceMinor = 0;
    let note = '';
    const left: typeof claimed = [...unsure];
    if (toBalance.length) {
      const minor = toBalance.reduce((s, x) => s + toMinor(x.data.amount), 0);
      // Stripe remembers a refused request under its key for a day, so a set
      // Stripe refused (e.g. the balance was short) gets a fresh key next time.
      const tries = Math.max(0, ...toBalance.map((x) => Number(x.data.balanceTries) || 0));
      try {
        // Deterministic idempotency key over the exact set of rows: a retried
        // payout of the same set creates at most one transfer.
        const idempotencyKey = createHash('sha256')
          .update(driverId + '|' + toBalance.map((x) => x.id).sort().join(',') + (tries ? '|' + tries : ''))
          .digest('hex');
        const tr = await stripe.transfers.create(
          { amount: minor, currency, destination: accountId, metadata: { driverId, kind: 'balance', rows: String(toBalance.length), settlementId } },
          { idempotencyKey },
        );
        const batch = db.batch();
        toBalance.forEach((x) => batch.set(x.ref, {
          status: 'paid', paidAt: now(), transferId: tr.id, sourceCharge: null, paidBy: 'admin',
          settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete(),
        }, { merge: true }));
        await batch.commit();
        fromBalanceMinor = minor; lastTransfer = tr.id;
      } catch (err) {
        note = 'Stripe balance transfer failed: ' + errMessage(err);
        logger.error('balance payout failed', { driverId, err: errMessage(err) });
        if (stripeRefused(err)) {
          const batch = db.batch();
          toBalance.forEach((x) => batch.set(x.ref, { balanceTries: tries + 1 }, { merge: true }));
          await batch.commit().catch(() => {});
        }
        left.push(...toBalance);
      }
    }
    if (left.length) {
      const batch = db.batch();
      left.forEach((x) => batch.set(x.ref, { status: 'owed', settlementId: admin.firestore.FieldValue.delete(), settlingAt: admin.firestore.FieldValue.delete() }, { merge: true }));
      await batch.commit().catch((e) => logger.error('payout revert failed', errMessage(e)));
      if (!note) note = `${left.length} trip(s) could not be confirmed with Stripe — try again shortly.`;
    }
    const paidMinor = fromTripsMinor + fromBalanceMinor;
    const count = claimed.length - left.length;
    if (!count) throw new HttpsError('failed-precondition', note || 'Nothing could be paid');
    await audit(`${currency.toUpperCase()} ${paidMinor / 100} · ${count} trip(s) · ${fromTrips} from trip payments${fromBalanceMinor ? ' · ' + (fromBalanceMinor / 100) + ' from balance' : ''}${left.length ? ' · ' + left.length + ' left owed' : ''}`);
    return {
      paid: paidMinor / 100, count, currency: currency.toUpperCase(), transferId: lastTransfer, mock: false,
      fromTrips, fromTripsAmount: fromTripsMinor / 100,
      fromBalance: count - fromTrips, fromBalanceAmount: fromBalanceMinor / 100,
      left: left.length, note: note || undefined,
    };
  }
);

/* ===========================================================================
 * ApexCoin — the server-authoritative loyalty ledger
 *
 * Balances live where only the Admin SDK can write them (firestore.rules
 * blocks self-writes): clients on users/{uid}.apexBalance, drivers on
 * drivers/{uid}.apexcoin. Every movement is a row in the append-only
 * `coin_ledger`; booking-triggered awards use DETERMINISTIC ledger ids +
 * create(), so a re-fired trigger can never double-award.
 *
 * Earn:   awardBookingCoins (client, 5% of the cash portion) and the
 *         completed-trip branch of onBookingWrite (driver, 2% of their pay).
 * Redeem: redeemApexCoins (client pays with coins at checkout, transactional,
 *         clamped to their balance) and redeemDriverCoins (driver cashes out;
 *         the £ lands in driver_payouts as 'owed', settled by payoutDriver).
 *
 * The apps preview the same maths from the shared engine (src/coin/coin.ts —
 * mirrored in ./logic.ts) but the ledger here is the source of truth.
 * =========================================================================== */

/** Ledger ids embed user-supplied refs — keep them within Firestore doc-id rules. */
function coinLedgerId(...parts: string[]): string {
  return parts.join('_').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 500);
}

/**
 * Atomically append a ledger row and move the balance. `delta` defaults to
 * +amount (an earn); redemptions pass a negative delta. Returns false if the
 * deterministic ledger row already exists (already credited — a no-op).
 */
async function creditCoins(opts: {
  ledgerId: string;
  balanceRef: FirebaseFirestore.DocumentReference;
  balanceField: string;
  entry: Omit<CoinLedgerEntry, 'at'>;
  delta?: number;
}): Promise<boolean> {
  const db = admin.firestore();
  const ledgerRef = db.collection('coin_ledger').doc(opts.ledgerId);
  try {
    await db.runTransaction(async (tx) => {
      const existing = await tx.get(ledgerRef);
      if (existing.exists) throw new Error('coin-ledger-exists');
      tx.set(ledgerRef, { ...opts.entry, at: admin.firestore.FieldValue.serverTimestamp() });
      tx.set(opts.balanceRef, { [opts.balanceField]: admin.firestore.FieldValue.increment(opts.delta ?? opts.entry.amount) }, { merge: true });
    });
    return true;
  } catch (err) {
    if (errMessage(err) === 'coin-ledger-exists') return false;
    throw err;
  }
}

// Client earn: 5% of the cash portion of every confirmed booking. Runs on the
// same document event as dispatch (onBookingCreated) but is deliberately its
// own trigger so a dispatch early-return can never skip the award.
export const awardBookingCoins = onDocumentCreated('bookings/{bookingId}', async (event) => {
  const snap = event.data;
  if (!snap) return;
  const b = (snap.data() as Booking) || {};
  if (!b.clientId) return;
  if (b.status && !['confirmed', 'pending', 'paid'].includes(b.status)) return;
  const fare = Number(b.price) || 0;
  if (fare <= 0) return;
  try {
    // The cash portion = fare minus any coins redeemed against this booking.
    // The redemption callable wrote its ledger row BEFORE the booking doc, so
    // reading it here is not a race.
    const [redeemRow, userSnap, rates] = await Promise.all([
      admin.firestore().doc(`coin_ledger/${coinLedgerId('redeem', b.clientId, b.ref || event.params.bookingId)}`).get(),
      admin.firestore().doc(`users/${b.clientId}`).get(),
      platformCoinRates(),
    ]);
    const redeemed = redeemRow.exists ? Number((redeemRow.data() as CoinLedgerEntry).amount) || 0 : 0;
    // Tiered earn: the client's CURRENT tier picks the % (3/4/5/6 by default).
    const tier = apexTierForBalance((userSnap.data() as User | undefined)?.apexBalance);
    const earn = clientCoinsEarned(fare - redeemed, rates.tiers[tier]);
    if (earn <= 0) return;
    const credited = await creditCoins({
      ledgerId: coinLedgerId('earn', event.params.bookingId),
      balanceRef: admin.firestore().doc(`users/${b.clientId}`),
      balanceField: 'apexBalance',
      entry: { uid: b.clientId, role: 'client', type: 'earn', amount: earn, reason: `Trip booking · ${tier} ${rates.tiers[tier]}%`, ref: b.ref || event.params.bookingId },
    });
    if (credited) logger.info('awardBookingCoins', { booking: event.params.bookingId, earn, redeemed, tier });
  } catch (err) { logger.error('awardBookingCoins', errMessage(err)); }
});

// Client redemption — "pay with ApexCoin" at checkout. Transactional: the
// balance can never go negative, and the deterministic ledger id makes a
// retried call return the original result instead of double-deducting.
export const redeemApexCoins = onCall({ region: 'us-central1' }, async (request: CallableRequest<{ amount?: number; bookingRef?: string }>) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const d = request.data || {};
  const requested = Math.floor(Number(d.amount));
  const bookingRef = String(d.bookingRef || '').trim();
  if (!Number.isFinite(requested) || requested <= 0 || requested > 100000) {
    throw new HttpsError('invalid-argument', 'amount must be a positive number of coins');
  }
  if (!bookingRef) throw new HttpsError('invalid-argument', 'bookingRef is required');
  const db = admin.firestore();
  const ledgerRef = db.doc(`coin_ledger/${coinLedgerId('redeem', uid, bookingRef)}`);
  const userRef = db.doc(`users/${uid}`);
  return db.runTransaction(async (tx) => {
    const [prior, userSnap] = await Promise.all([tx.get(ledgerRef), tx.get(userRef)]);
    const balance = Math.max(0, Number((userSnap.data() as User | undefined)?.apexBalance) || 0);
    if (prior.exists) {
      // Idempotent retry — the coins for this booking were already applied.
      return { redeemed: Number((prior.data() as CoinLedgerEntry).amount) || 0, balance };
    }
    const redeemed = clampCoinRedemption(requested, balance);
    if (redeemed <= 0) return { redeemed: 0, balance };
    tx.set(ledgerRef, {
      uid, role: 'client', type: 'redeem', amount: redeemed, reason: 'Trip payment', ref: bookingRef,
      at: admin.firestore.FieldValue.serverTimestamp(),
    } satisfies CoinLedgerEntry);
    tx.set(userRef, { apexBalance: admin.firestore.FieldValue.increment(-redeemed) }, { merge: true });
    return { redeemed, balance: balance - redeemed };
  });
});

// Driver cash-out: zero the AXC wallet and drop the £ into driver_payouts as
// 'owed' — the SAME rail trip earnings use, so payoutDriver settles it with
// the next Stripe transfer. No more "the desk will sort it": it's in the ledger.
export const redeemDriverCoins = onCall({ region: 'us-central1' }, async (request: CallableRequest) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const db = admin.firestore();
  const driverRef = db.doc(`drivers/${uid}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(driverRef);
    if (!snap.exists) throw new HttpsError('failed-precondition', 'No driver profile');
    const balance = round2(Math.max(0, Number((snap.data() as Driver).apexcoin) || 0));
    if (balance <= 0) return { redeemed: 0, balance: 0 };
    tx.set(driverRef, { apexcoin: 0 }, { merge: true });
    tx.set(db.collection('coin_ledger').doc(), {
      uid, role: 'driver', type: 'redeem', amount: balance, reason: 'Cash redemption',
      at: admin.firestore.FieldValue.serverTimestamp(),
    } satisfies CoinLedgerEntry);
    tx.set(db.collection('driver_payouts').doc(), {
      driverId: uid, bookingRef: 'AXC redemption', amount: balance, currency: 'GBP',
      status: 'owed', source: 'axc',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    } satisfies DriverPayout);
    return { redeemed: balance, balance: 0 };
  });
});

/* ===========================================================================
 * ApexCoin recurring bonuses — the amounts the apps advertise, paid for real.
 *
 * On the 1st of each month (Europe/London): Gold members get 200 APEX,
 * Platinum 500, and drivers rated ≥4.9 over ≥5 rated trips get 10 AXC.
 * One deterministic ledger row per user per month (`monthly_{YYYY-MM}_{uid}` /
 * `ratingbonus_{YYYY-MM}_{uid}`) makes the run idempotent — re-running a
 * month is a no-op. `runCoinBonuses` lets an admin trigger the same run on
 * demand (and is how the emulator test drives it).
 * =========================================================================== */

async function awardMonthlyCoinBonuses(now: Date): Promise<{ month: string; clients: number; drivers: number }> {
  const db = admin.firestore();
  const month = bonusMonthKey(now);
  let clients = 0;
  let drivers = 0;

  // Client tier bonuses — everyone at Gold or above (balance ≥ 2000).
  const gold = await db.collection('users').where('apexBalance', '>=', 2000).get();
  for (const snap of gold.docs) {
    const bonus = monthlyBonusForBalance((snap.data() as User).apexBalance);
    if (bonus <= 0) continue;
    const tier = apexTierForBalance((snap.data() as User).apexBalance);
    const credited = await creditCoins({
      ledgerId: coinLedgerId('monthly', month, snap.id),
      balanceRef: snap.ref,
      balanceField: 'apexBalance',
      entry: { uid: snap.id, role: 'client', type: 'earn', amount: bonus, reason: `${tier} monthly bonus` },
    }).catch((err) => { logger.error('monthly client bonus', snap.id, errMessage(err)); return false; });
    if (credited) clients++;
  }

  // Top-rated driver bonus — rating ≥ 4.9 across ≥ 5 rated trips.
  const rated = await db.collection('drivers').where('rating', '>=', 4.9).get();
  for (const snap of rated.docs) {
    const d = snap.data() as Driver;
    if (!qualifiesForRatingBonus(d)) continue;
    const credited = await creditCoins({
      ledgerId: coinLedgerId('ratingbonus', month, snap.id),
      balanceRef: snap.ref,
      balanceField: 'apexcoin',
      entry: { uid: snap.id, role: 'driver', type: 'earn', amount: DRIVER_RATING_BONUS, reason: 'Top-rated driver bonus' },
    }).catch((err) => { logger.error('rating bonus', snap.id, errMessage(err)); return false; });
    if (credited) drivers++;
  }

  logger.info('awardMonthlyCoinBonuses', { month, clients, drivers });
  return { month, clients, drivers };
}

export const monthlyCoinBonuses = onSchedule(
  { schedule: '0 6 1 * *', timeZone: 'Europe/London', region: 'us-central1' },
  async () => { await awardMonthlyCoinBonuses(new Date()); },
);

// Admin-triggered run of the same month's bonuses (idempotent, so safe).
export const runCoinBonuses = onCall({ region: 'us-central1' }, async (request: CallableRequest) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  if (!(await isAdminUid(request.auth.uid))) throw new HttpsError('permission-denied', 'Admin only');
  return awardMonthlyCoinBonuses(new Date());
});

/* ===========================================================================
 * coinSupplyStats — the public transparency figures.
 *
 * Aggregated straight from the append-only coin_ledger (the source of truth,
 * unlike the apps' device-local event feeds): issued, redeemed, in-app and
 * on-chain circulation, plus the public chain config so anyone can check
 * that the AXC contract's totalSupply() equals `onchain`. No auth — it
 * exposes only totals, no per-user data. Cached per warm instance.
 * =========================================================================== */

let _supplyCache: { stats: Record<string, unknown>; at: number } | null = null;
export const coinSupplyStats = onCall({ region: 'us-central1' }, async () => {
  if (_supplyCache && Date.now() - _supplyCache.at < 300_000) return _supplyCache.stats;
  const db = admin.firestore();
  const sumOf = async (type: string): Promise<number> => {
    const agg = await db.collection('coin_ledger').where('type', '==', type)
      .aggregate({ total: admin.firestore.AggregateField.sum('amount') }).get();
    return round2(Number(agg.data().total) || 0);
  };
  const [issued, redeemed, withdrawn, deposited] = await Promise.all([
    sumOf('earn'), sumOf('redeem'), sumOf('withdraw'), sumOf('deposit'),
  ]);
  const onchain = Math.max(0, round2(withdrawn - deposited));
  let chain: Record<string, unknown> = {};
  try {
    const snap = await db.doc('settings/chain').get();
    const s = snap.exists ? (snap.data() as Record<string, unknown>) : {};
    if (s.enabled && s.contractAddress) {
      chain = { contractAddress: s.contractAddress, chainId: s.chainId || null, explorerBase: s.explorerBase || '' };
    }
  } catch { /* chain info optional */ }
  const stats = {
    issued, redeemed, onchain,
    circulating: Math.max(0, round2(issued - redeemed - onchain)),
    chain,
    at: new Date().toISOString(),
  };
  _supplyCache = { stats, at: Date.now() };
  return stats;
});

// ── Driver accounts ─────────────────────────────────────────────────────────
// The team adds a chauffeur from the admin console (Drivers → Add Driver).
// Drivers can't sign themselves up: the security rules only treat an account
// as a driver once users/{uid}.role is 'driver', which only an admin can set.
const DRIVER_APP_URL = process.env.DRIVER_APP_URL || 'https://apexvip.uk/apexvip-driver.html';

/** A link for the driver to choose a password, then go on to the driver app. */
async function driverPasswordLink(email: string): Promise<string> {
  try {
    return await admin.auth().generatePasswordResetLink(email, { url: DRIVER_APP_URL });
  } catch (e) {
    // The driver app's domain isn't on Firebase Auth's authorised list. The
    // link still works; it just doesn't lead back to the app afterwards.
    const code = String((e as { code?: string }).code || '');
    if (!/continue-uri/.test(code)) throw e;
    logger.warn('driver password link: continue URL refused', { code });
    return admin.auth().generatePasswordResetLink(email);
  }
}

/**
 * Keep the `driver` sign-in claim in step with users/{uid}.role. Storage rules
 * can't read Firestore, so the claim is what lets a driver upload their
 * documents. Other claims are left as they are. Returns true if it changed.
 */
async function syncDriverClaim(uid: string, isDriver: boolean): Promise<boolean> {
  const u = await admin.auth().getUser(uid);
  const claims = { ...(u.customClaims || {}) } as Record<string, unknown>;
  if ((claims.driver === true) === isDriver) return false;
  if (isDriver) claims.driver = true; else delete claims.driver;
  await admin.auth().setCustomUserClaims(uid, claims);
  return true;
}

/**
 * createDriverAccount({ name, email, phone?, vehicle?, reg?, convertExisting? })
 * — admin only. Makes the sign-in, marks it as a driver, adds them to the
 * Drivers list and emails them a link to choose their password.
 *   created    a new sign-in (or one made earlier that was never used, e.g.
 *              a request that stopped part-way).
 *   converted  the email already had a sign-in (a client account, which needs
 *              convertExisting: true). It keeps its password.
 *   already    already a driver: the details are updated.
 * A sign-in nobody has used yet gets a fresh choose-a-password link, emailed
 * and returned so the team can text it (e.g. when the last one expired). An
 * account in use keeps its password and is sent nothing.
 * A team admin's account is never changed.
 */
export const createDriverAccount = onCall(
  { secrets: [SENDGRID_API_KEY], region: 'us-central1' },
  async (request: CallableRequest<Record<string, unknown>>) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
    const adminUid = request.auth.uid;
    if (!(await isAdminUid(adminUid))) throw new HttpsError('permission-denied', 'Admin only');
    const cleaned = cleanDriverInvite(request.data);
    if (!cleaned.ok) throw new HttpsError('invalid-argument', cleaned.problem);
    const { name, email, phone, vehicle, reg } = cleaned.invite;
    const convertExisting = (request.data || {}).convertExisting === true;
    const auth = admin.auth();
    const db = admin.firestore();
    const adminOnly = () => new HttpsError('failed-precondition', 'That email belongs to a team admin account. Use a different email for the driver sign-in.');

    let user = await auth.getUserByEmail(email).catch((e) => {
      if ((e as { code?: string }).code === 'auth/user-not-found') return null;
      throw e;
    });
    // No password and no Google/Apple sign-in: nobody can have used this
    // account. (Not lastSignInTime: some backends stamp it at creation.)
    const unused = (u: admin.auth.UserRecord) => !(u.providerData || []).length;
    let outcome: 'created' | 'converted' | 'already' = 'created';
    if (user) {
      const prof = (await db.doc(`users/${user.uid}`).get()).data() as Record<string, unknown> | undefined;
      if (prof?.role === 'admin') throw adminOnly();
      if (prof?.role === 'driver') outcome = 'already';
      else if (!prof && unused(user)) outcome = 'created';
      else if (prof && !convertExisting) {
        // A sign-in with no profile was never used as a client: it becomes a
        // driver without asking.
        throw new HttpsError('already-exists', `${email} already has a client account.`,
          { existing: 'client', name: String(prof.name || user.displayName || '') });
      } else outcome = 'converted';
    } else {
      try {
        user = await auth.createUser({ email, displayName: name });
      } catch (e) {
        if ((e as { code?: string }).code === 'auth/email-already-exists') {
          throw new HttpsError('aborted', 'That email was registered a moment ago. Please try again.');
        }
        throw e;
      }
    }

    const uid = user.uid;
    const now = admin.firestore.FieldValue.serverTimestamp();
    const userRef = db.doc(`users/${uid}`);
    const driverRef = db.doc(`drivers/${uid}`);
    await db.runTransaction(async (tx) => {
      const [u, d] = await Promise.all([tx.get(userRef), tx.get(driverRef)]);
      const cur = (u.data() || {}) as Record<string, unknown>;
      if (cur.role === 'admin') throw adminOnly();
      tx.set(userRef, {
        role: 'driver', name, email,
        ...(phone ? { phone } : {}),
        ...(vehicle ? { vehicle } : {}),
        ...(reg ? { reg } : {}),
        ...(cur.market ? {} : { market: 'london' }),
        ...(cur.role === 'driver' ? {} : { driverSince: now, addedBy: adminUid }),
      }, { merge: true });
      tx.set(driverRef, {
        name, role: 'driver',
        ...(vehicle ? { vehicle, model: vehicle } : {}),
        ...(reg ? { reg } : {}),
        ...(d.exists ? {} : { status: 'offline', createdAt: now }),
      }, { merge: true });
    });

    await syncDriverClaim(uid, true);

    // Only a sign-in nobody has used gets a link from here, so the team may
    // hold the link too. An account in use keeps its password.
    let setupLink: string | null = null;
    let emailed = false;
    if (unused(user)) {
      setupLink = await driverPasswordLink(email);
      const first = name.split(' ')[0];
      emailed = await sendEmail(email, 'Your ApexVIP driver account', [
        `Hello ${first},`,
        '',
        "You've been added as a chauffeur on ApexVIP.",
        '',
        'Choose your password here (the link works for one hour):',
        setupLink,
        '',
        `Then sign in to the driver app with ${email}:`,
        DRIVER_APP_URL,
        '',
        'If the link has expired, open the driver app and tap "Forgot password?".',
        '',
        'ApexVIP',
      ].join('\n')).catch(() => false);
    }
    const hasPassword = (user.providerData || []).some((p) => p.providerId === 'password');
    await db.collection('audit_log').add({
      ts: now, actorUid: adminUid, actorName: 'Admin (server)',
      action: outcome === 'already' ? 'driver_updated' : 'driver_added', target: uid,
      detail: `${name} · ${outcome}${emailed ? ' · emailed' : ''}`,
    }).catch(() => {});
    logger.info('createDriverAccount', { uid, outcome, emailed });
    return { uid, outcome, emailed, setupLink, hasPassword, loginUrl: DRIVER_APP_URL };
  }
);

/**
 * syncDriverAccess() — the signed-in user. Brings their `driver` sign-in claim
 * in step with users/{uid}.role (which only the team can set), so drivers made
 * before the claim existed, or by hand in the Firebase console, can upload
 * their documents. The driver app calls it after sign-in when the claim is
 * missing, then refreshes its token.
 */
export const syncDriverAccess = onCall({ region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  const uid = request.auth.uid;
  const prof = (await admin.firestore().doc(`users/${uid}`).get()).data() as Record<string, unknown> | undefined;
  const driver = prof?.role === 'driver';
  const changed = await syncDriverClaim(uid, driver);
  if (changed) logger.info('syncDriverAccess', { uid, driver });
  return { driver, changed };
});
