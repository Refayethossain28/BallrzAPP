/**
 * ApexVIP backend — pure logic, extracted from index.ts so it can be unit-tested
 * without Firebase. These are the deterministic helpers behind pricing bounds,
 * the 80% driver split, booking-lifecycle messaging, and compliance expiry.
 * index.ts imports them; logic.test.ts covers them.
 */

import type { Booking, Pricing } from './types.js';

/** Round to the nearest £5. */
export const round5 = (x: number): number => Math.round(x / 5) * 5;

/** ISO date `dateStr` plus `days`, as YYYY-MM-DD (noon-anchored to dodge DST). */
export function isoPlusDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Plausible-fare floor/ceiling from the operator rate card. Used to reject a
 * tampered/ runaway Square charge. Pure: index.ts reads settings/pricing and
 * passes it here.
 */
export function computeFareBounds(p: Pricing): { floor: number; ceiling: number } {
  const num = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Number(v) : d);
  const minFare = Math.min(num(p.min_fare_s, 38), num(p.min_fare_v, 50));
  const dayV = num(p.day_v, 550);
  const hourlyV = num(p.hourly_v_rate, 75);
  const peak = 1 + num(p.peak_surcharge_pct, 15) / 100;
  const ceiling = Math.max(dayV, hourlyV * 12) * peak * 3 + 500;
  const floor = Math.max(5, Math.floor(minFare * 0.5));
  return { floor, ceiling };
}

/** Clamp a platform commission percentage to a sane 0–50 range (default 20). */
export function normalizeCommissionPct(pct: unknown): number {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 20;
  return Math.min(50, Math.max(0, Math.round(n)));
}

/**
 * Driver's earning for a completed trip (payout ledger). Defaults to the
 * commission model's fixed 20% platform cut (driver keeps 80%); under the
 * subscription model the admin-set commission is passed in instead.
 */
export function driverEarning(b: Booking, commissionPct = 20): number {
  return splitFare(Number(b.baseFare) || Number(b.price) || 0, b, commissionPct);
}

/** Driver pay shown on a dispatched open_job (same split, default £95 base). */
export function dispatchPay(b: Booking, commissionPct = 20): number {
  return splitFare(Number(b.baseFare) || Number(b.price) || 95, b, commissionPct);
}

/**
 * Most a booking may pass to its driver as the London Congestion Charge (TfL
 * charges £18 a day). The field is written by the client, so it is capped
 * here and can never exceed the fare itself.
 */
export const MAX_CONGESTION_PASS = 30;

/** The congestion charge inside a fare that goes to the driver in full. */
export function congestionPass(b: Booking, fare: number): number {
  const cc = Number(b.congestionCharge);
  if (!Number.isFinite(cc) || cc <= 0) return 0;
  return Math.min(cc, MAX_CONGESTION_PASS, Math.max(0, fare));
}

/** Driver's share of a fare: the split, plus any congestion charge in full (the driver pays it). */
function splitFare(fare: number, b: Booking, commissionPct: number): number {
  const keep = (100 - normalizeCommissionPct(commissionPct)) / 100;
  const cc = congestionPass(b, fare);
  return Math.round((fare - cc) * keep + cc);
}

/*
 * ApexCoin — the server-authoritative earn maths. Mirrors the shared engine
 * module (apexvip-web/src/coin/coin.ts), the same way normalizeCommissionPct
 * mirrors membership.ts: the browser previews with the engine copy, but the
 * ledger triggers/callables in index.ts award and deduct with THESE.
 *
 * Clients earn BY TIER (their balance's tier picks the %); drivers earn a
 * flat % of pay. All five numbers are admin-tunable via `settings/coins`,
 * clamped 0–20 with defaults 3/4/5/6 (Bronze→Platinum) and 2 (driver).
 */
export type ApexTier = 'Bronze' | 'Silver' | 'Gold' | 'Platinum';
export const DEFAULT_TIER_EARN_PCT: Record<ApexTier, number> = { Bronze: 3, Silver: 4, Gold: 5, Platinum: 6 };
export const DEFAULT_DRIVER_EARN_PCT = 2;

/** Round to 2 decimals without float drift. */
export const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/** The tier a coin balance sits in (mirrors the engine's apexTier). */
export function apexTierForBalance(balance: unknown): ApexTier {
  const b = Number(balance) || 0;
  return b >= 5000 ? 'Platinum' : b >= 2000 ? 'Gold' : b >= 500 ? 'Silver' : 'Bronze';
}

export interface CoinRateSettings {
  bronzePct?: number;
  silverPct?: number;
  goldPct?: number;
  platinumPct?: number;
  driverPct?: number;
}

export interface CoinEarnRates {
  tiers: Record<ApexTier, number>;
  driverPct: number;
}

function normalizeEarnPct(v: unknown, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return round2(Math.min(20, Math.max(0, n)));
}

/** Normalize `settings/coins` into a full rate card (defaults 3/4/5/6 + 2). */
export function coinEarnRates(s?: CoinRateSettings | null): CoinEarnRates {
  return {
    tiers: {
      Bronze: normalizeEarnPct(s?.bronzePct, DEFAULT_TIER_EARN_PCT.Bronze),
      Silver: normalizeEarnPct(s?.silverPct, DEFAULT_TIER_EARN_PCT.Silver),
      Gold: normalizeEarnPct(s?.goldPct, DEFAULT_TIER_EARN_PCT.Gold),
      Platinum: normalizeEarnPct(s?.platinumPct, DEFAULT_TIER_EARN_PCT.Platinum),
    },
    driverPct: normalizeEarnPct(s?.driverPct, DEFAULT_DRIVER_EARN_PCT),
  };
}

/** Whole APEX a client earns on the cash portion of a fare at a tier's %. */
export function clientCoinsEarned(farePaid: number, ratePct: number = DEFAULT_TIER_EARN_PCT.Bronze): number {
  const n = Number(farePaid);
  const pct = normalizeEarnPct(ratePct, DEFAULT_TIER_EARN_PCT.Bronze);
  return Number.isFinite(n) && n > 0 ? Math.round(n * (pct / 100)) : 0;
}

/** AXC (2 dp) a driver earns on a completed job's pay (default 2%). */
export function driverCoinsEarned(jobPay: number, ratePct: number = DEFAULT_DRIVER_EARN_PCT): number {
  const n = Number(jobPay);
  const pct = normalizeEarnPct(ratePct, DEFAULT_DRIVER_EARN_PCT);
  return Number.isFinite(n) && n > 0 ? round2(n * (pct / 100)) : 0;
}

/*
 * Recurring bonuses — the amounts the apps advertise, paid by the monthly
 * bonus run + the completed-trip milestone check in index.ts. Idempotency
 * comes from deterministic coin_ledger ids (one per user per month / per
 * milestone), so re-runs and trigger re-fires can never double-pay.
 */
export const GOLD_MONTHLY_BONUS = 200; // APEX, clients at Gold
export const PLATINUM_MONTHLY_BONUS = 500; // APEX, clients at Platinum
export const DRIVER_RATING_BONUS = 10; // AXC/month, rating ≥ 4.9 over ≥ RATING_BONUS_MIN_TRIPS
export const RATING_BONUS_MIN_RATING = 4.9;
export const RATING_BONUS_MIN_TRIPS = 5;
export const DRIVER_MILESTONE_BONUS = 25; // AXC per MILESTONE_EVERY completed trips
export const MILESTONE_EVERY = 50;

/** 'YYYY-MM' key for one month's bonus run (Europe/London month boundaries). */
export function bonusMonthKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).format(now);
  return parts.slice(0, 7); // en-CA formats as YYYY-MM
}

/** The monthly client bonus a balance's tier earns (0 below Gold). */
export function monthlyBonusForBalance(balance: unknown): number {
  const tier = apexTierForBalance(balance);
  return tier === 'Platinum' ? PLATINUM_MONTHLY_BONUS : tier === 'Gold' ? GOLD_MONTHLY_BONUS : 0;
}

/** Whether a driver profile qualifies for the monthly top-rated bonus. */
export function qualifiesForRatingBonus(d: { rating?: number; ratingCount?: number } | null | undefined): boolean {
  return Number(d?.rating) >= RATING_BONUS_MIN_RATING && Number(d?.ratingCount) >= RATING_BONUS_MIN_TRIPS;
}

/** The milestone bonus due when a driver's completed-trip count hits `count` (0 if none). */
export function milestoneBonusAt(count: number): number {
  return Number.isInteger(count) && count > 0 && count % MILESTONE_EVERY === 0 ? DRIVER_MILESTONE_BONUS : 0;
}

/**
 * Clamp a client redemption request: whole coins, never more than the balance,
 * never negative. The fare cap is applied by the caller (it knows the fare).
 */
export function clampCoinRedemption(requested: unknown, balance: unknown): number {
  const want = Math.floor(Number(requested));
  const bal = Math.floor(Math.max(0, Number(balance) || 0));
  if (!Number.isFinite(want) || want <= 0) return 0;
  return Math.min(want, bal);
}

/** Which lifecycle message (if any) a booking write represents. */
export function bookingEvent(before: Booking | null, after: Booking | null): string | null {
  if (!after) return null;                 // deleted
  if (!before) return 'received';          // newly created
  if (before.status !== after.status) {
    switch (after.status) {
      case 'confirmed':       return 'confirmed';
      // 'accepted' is set when a chauffeur is assigned (admin dispatch or a
      // driver claiming an open job); the driver app writes 'en_route' when
      // they set off for the pickup.
      case 'accepted':
      case 'driver_assigned': return 'driver_assigned';
      case 'en_route':
      case 'arriving':        return 'en_route';
      case 'arrived':         return 'arrived';
      case 'completed':       return 'completed';
      case 'cancelled':       return 'cancelled';
      default: return null;
    }
  }
  if (!before.driverName && after.driverName) return 'driver_assigned';
  return null;
}

// ── Open jobs (the driver app's Jobs → Available list) ───────────────────────
// open_jobs/{bookingId} is created when a booking comes in. It must come off
// the list once the booking stops needing a driver, or once its pickup time
// has gone, or drivers see jobs nobody can take.

/** Booking statuses that still need a driver (no status counts too). */
export const OPEN_JOB_STATUSES = ['confirmed', 'pending', 'paid', 'offered'];
/** An unclaimed job stays on offer this long after its pickup time. pickupAt
 *  reads London time as UTC (up to an hour late in summer), so the driver app,
 *  which uses the phone's clock, hides it an hour after pickup and this closes
 *  it soon after. */
export const OPEN_JOB_GRACE_MS = 2 * 3600000;
/** A job with no pickup date is closed this long after it was offered. */
export const OPEN_JOB_UNDATED_MAX_MS = 12 * 3600000;

/** Whether a booking still needs a driver: open status, nobody assigned, fare not flagged. */
export function bookingNeedsDriver(b: Booking | null | undefined): boolean {
  if (!b) return false;
  if (b.status && !OPEN_JOB_STATUSES.includes(b.status)) return false;
  return !b.driverId && !b.fareFlagged;
}

/**
 * Why an open job should come off the Available list, or null while it's still
 * open. `job` carries the open job's own date/time and when it was offered, used
 * when the booking has none.
 */
export function openJobCloseReason(
  b: Booking | null | undefined,
  job: { date?: unknown; time?: unknown; createdAtMs?: unknown },
  nowMs: number,
): string | null {
  if (!b) return 'booking deleted';
  if (b.status && !OPEN_JOB_STATUSES.includes(b.status)) return `booking ${b.status}`;
  if (b.driverId) return 'driver assigned';
  if (b.fareFlagged) return 'booking flagged for review';
  const at = pickupAt(b.date ?? job.date, b.time ?? job.time);
  if (at) return nowMs > at.getTime() + OPEN_JOB_GRACE_MS ? 'pickup time passed' : null;
  const offered = Number(job.createdAtMs);
  if (offered > 0 && nowMs - offered > OPEN_JOB_UNDATED_MAX_MS) return 'no pickup date, offered over 12 hours ago';
  return null;
}

/** The [subject, body] for a lifecycle event, or null. */
export function bookingMessage(event: string, b: Booking): [string, string] | null {
  const ref = b.ref || b.bookingRef || '';
  const route = [b.pickup, b.dropoff || b.airport].filter(Boolean).join(' → ');
  const when = [b.date, b.time].filter(Boolean).join(' ');
  const M: Record<string, [string, string]> = {
    received:        ['We\'ve received your booking', `Thank you — we've received your ApexVIP booking ${ref}. ${route}${when ? ' · ' + when : ''}. We'll confirm your chauffeur shortly.`],
    confirmed:       ['Your booking is confirmed', `Your ApexVIP journey ${ref} is confirmed. ${route}${when ? ' · ' + when : ''}.`],
    driver_assigned: ['Your chauffeur is assigned', `${b.driverName || 'Your chauffeur'} will be looking after you for booking ${ref}${b.vehicle ? ' in a ' + b.vehicle : ''}.`],
    en_route:        ['Your chauffeur is on the way', `Your ApexVIP chauffeur is en route for booking ${ref}. ${route}.`],
    arrived:         ['Your chauffeur has arrived', `${b.driverName || 'Your chauffeur'} has arrived${b.pickup ? ' at ' + b.pickup : ''} for booking ${ref}${b.vehicle ? ' in a ' + b.vehicle : ''}.`],
    completed:       ['Thank you for travelling with ApexVIP', `Your journey ${ref} is complete. A receipt is available in the app. We hope to welcome you again soon.`],
    cancelled:       ['Your booking has been cancelled', `Your ApexVIP booking ${ref} has been cancelled. Any eligible refund will follow per our cancellation policy.`],
  };
  return M[event] || null;
}

// ── Driver job alerts (push) ───────────────────────────────────────────────
// A new open job is pushed to every driver in its market who could take it:
// online, or offline (a tap tells them to go online for it), except offline
// drivers during quiet hours. Not a driver on a trip (status 'ontrip'), and not
// one off the road: an online driver unless the team marked them not compliant
// (an expired document), an offline one only once the team has approved them,
// as the app won't let anyone else go online. A job the team assigns by hand
// is pushed to that driver alone, whatever the time.

/** A drivers/{id} doc, as far as job alerts care. */
export interface AlertDriver {
  id: string;
  status?: unknown;
  market?: unknown;
  compliance?: { compliant?: unknown } | null;
}

/**
 * Driver ids to alert about a new open job in `market`. Drivers with no market
 * are London's, as in the driver app. `quiet`: it's quiet hours, so offline
 * drivers are left alone.
 */
export function jobAlertRecipients(drivers: AlertDriver[], market: unknown, opts: { quiet?: boolean } = {}): string[] {
  const m = String(market || 'london');
  const ids = new Set<string>();
  for (const d of drivers) {
    if (!d || !d.id || d.status === 'ontrip') continue;
    if (String(d.market || 'london') !== m) continue;
    const online = d.status === 'online';
    if (!online && opts.quiet) continue;
    const compliant = d.compliance ? d.compliance.compliant : undefined;
    if (online ? compliant === false : compliant !== true) continue;
    ids.add(d.id);
  }
  return [...ids];
}

// Quiet hours: offline drivers aren't alerted about new jobs overnight, in the
// market's own time. settings/dispatch.quietHours = { start, end } ('HH:MM'),
// set from the admin console; the same start and end turns them off.
export const DEFAULT_QUIET_HOURS = { start: '22:00', end: '07:00' };
const MARKET_TIME_ZONES: Record<string, string> = { london: 'Europe/London', dubai: 'Asia/Dubai' };

/** The time zone a market's quiet hours are in. Unknown markets use London's. */
export function marketTimeZone(market: unknown): string {
  return MARKET_TIME_ZONES[String(market || 'london')] || 'Europe/London';
}

/** Minutes after midnight for 'HH:MM' (00:00–23:59), or null. */
export function hhmmMinutes(v: unknown): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** The quiet hours to use: the saved ones if both times are valid, else the default. */
export function quietHoursSetting(saved: unknown): { start: string; end: string } {
  const q = (saved && typeof saved === 'object' ? saved : {}) as { start?: unknown; end?: unknown };
  return hhmmMinutes(q.start) != null && hhmmMinutes(q.end) != null
    ? { start: String(q.start).trim().padStart(5, '0'), end: String(q.end).trim().padStart(5, '0') }
    : { ...DEFAULT_QUIET_HOURS };
}

/** Minutes after midnight at `now` on the clock in `timeZone`. */
export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return (get('hour') % 24) * 60 + get('minute');
}

/** Whether `minutes` after midnight falls in quiet hours: from start up to (not including) end, across midnight when start is later. */
export function inQuietHours(minutes: number, saved: unknown): boolean {
  const q = quietHoursSetting(saved);
  const start = hhmmMinutes(q.start) as number, end = hhmmMinutes(q.end) as number;
  if (start === end) return false;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CURRENCY_SIGN: Record<string, string> = { GBP: '£', USD: '$', EUR: '€' };

/** '£96', '$120', 'AED 685'; '' when there's no amount. */
export function moneyLabel(amount: unknown, currency: unknown = 'GBP'): string {
  const n = Math.round(Number(amount));
  if (!Number.isFinite(n) || n <= 0) return '';
  const code = String(currency || 'GBP').toUpperCase();
  return CURRENCY_SIGN[code] ? `${CURRENCY_SIGN[code]}${n}` : `${code} ${n}`;
}

/** The first part of an address, kept short for a notification: 'Terminal 5, Heathrow' → 'Terminal 5'. */
export function shortPlace(address: unknown, max = 40): string {
  const first = String(address || '').split(',')[0].replace(/\s+/g, ' ').trim();
  return first.length > max ? first.slice(0, max - 1).trimEnd() + '…' : first;
}

/** When a job is: '15 Dec, 09:30', '15 Dec', or 'Now'. */
export function jobWhen(date: unknown, time: unknown): string {
  const t = String(time || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim());
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return t && t.toLowerCase() !== 'now' ? t : 'Now';
  const day = `${Number(m[3])} ${month}`;
  return t && t.toLowerCase() !== 'now' ? `${day}, ${t}` : day;
}

/** An open_jobs or jobs doc, as far as the alert text cares. */
export interface AlertJob {
  pay?: unknown;
  currency?: unknown;
  serviceLabel?: unknown;
  pickup?: unknown;
  dropoff?: unknown;
  date?: unknown;
  time?: unknown;
}

/** The notification for a new open job ('open') or one the team assigned to the driver ('assigned'). */
export function jobAlertMessage(job: AlertJob, kind: 'open' | 'assigned'): { title: string; body: string } {
  const pay = moneyLabel(job.pay, job.currency);
  const route = [shortPlace(job.pickup), shortPlace(job.dropoff)].filter(Boolean).join(' → ');
  const parts = [String(job.serviceLabel || '').trim(), route, jobWhen(job.date, job.time)].filter(Boolean);
  const title = (kind === 'assigned' ? 'Job assigned to you' : 'New job') + (pay ? ` · ${pay}` : '');
  const body = parts.join(' · ') + (kind === 'assigned' ? '. Open the app to accept it.' : '');
  return { title, body };
}

/** Whole days from `now` (UTC midnight) until an ISO date; null if unparseable. */
export function daysUntil(iso: string | undefined, now: Date = new Date()): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const n = new Date(now); n.setUTCHours(0, 0, 0, 0);
  return Math.round((d.getTime() - n.getTime()) / 86400000);
}

/** Reminder milestones: 30/14/7/3/1/0 days out, then weekly once expired. */
export const REMIND_DAYS = new Set([30, 14, 7, 3, 1, 0]);
export const shouldRemind = (dl: number | null): boolean =>
  dl != null && (REMIND_DAYS.has(dl) || (dl < 0 && dl % 7 === 0));

/** "HH:MM" out of an ISO datetime string, or ''. */
export const flightHHMM = (iso: unknown): string =>
  (typeof iso === 'string' && iso.length >= 16 ? iso.slice(11, 16) : '');

/* ------------------------- Atlas Pro unlock codes ------------------------ */
/* Server-side mirror of atlas/engine.js (makeProCode/validProCode) so the
 * Stripe webhook can mint codes the app verifies offline. The parity test in
 * logic.test.ts runs both implementations against each other — change one,
 * change both. */

const PRO_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function proChecksum(body: string): string {
  let h = 7;
  for (let i = 0; i < body.length; i++) h = (h * 33 + body.charCodeAt(i) * (i + 3)) % 923521;
  return PRO_ALPHABET[h % 31] + PRO_ALPHABET[Math.floor(h / 31) % 31];
}

/** Mint an 'ATLS-XXXX-XXXX-CC' code; `rand` is injected for determinism in tests. */
export function makeProCode(rand: () => number = Math.random): string {
  let body = '';
  for (let i = 0; i < 8; i++) body += PRO_ALPHABET[Math.floor(rand() * 31) % 31];
  const c = proChecksum(body);
  return `ATLS-${body.slice(0, 4)}-${body.slice(4)}-${c}`;
}

/** True iff the code normalises to ATLS + 8 body chars whose checksum matches. */
export function validProCode(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  const s = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== 14 || s.slice(0, 4) !== 'ATLS') return false;
  const body = s.slice(4, 12);
  for (const ch of body) if (PRO_ALPHABET.indexOf(ch) < 0) return false;
  return proChecksum(body) === s.slice(12);
}

/** The fulfilment email for a paid Atlas Pro code. */
export function atlasProEmail(code: string): { subject: string; text: string } {
  return {
    subject: 'Your ⭐ Atlas Pro code',
    text: [
      'Thank you for buying Atlas Pro!',
      '',
      `Your unlock code:  ${code}`,
      '',
      'To activate: open Atlas (https://apexvip.uk/atlas/), tap ⚙️ Settings →',
      '⭐ Atlas Pro, enter the code and tap Activate. It verifies on your',
      'phone — no account needed — and it\'s yours forever.',
      '',
      'Pro gives you 6 offline route packs, a 30-clip dashcam vault and the',
      '⭐ badge in convoys.',
      '',
      'Keep this email: the code re-activates Pro if you ever reset the app.',
      '— Atlas',
    ].join('\n'),
  };
}

/** 🛡 The Guardian alert email — sent when a driver misses the crash
 *  countdown. Deterministic and plain: a scared parent should understand
 *  it in one read. Mirrors the app's guardianMessage (atlas/engine.js). */
export function guardianEmail(f: { name?: string; lat?: number; lon?: number; watch?: string; t?: number }):
    { subject: string; text: string } {
  const who = (f.name || '').trim().slice(0, 40) || 'An Atlas driver';
  const when = typeof f.t === 'number' && isFinite(f.t) ? new Date(f.t).toUTCString() : 'just now';
  const lines = [
    `${who} may have been in a crash and did not respond to their satnav's check-in.`,
    '',
    `Time: ${when}`,
  ];
  if (typeof f.lat === 'number' && typeof f.lon === 'number' && isFinite(f.lat) && isFinite(f.lon) && (f.lat !== 0 || f.lon !== 0)) {
    lines.push(`Last known position: ${f.lat.toFixed(5)}, ${f.lon.toFixed(5)}`);
    lines.push(`Map: https://www.openstreetmap.org/?mlat=${f.lat.toFixed(5)}&mlon=${f.lon.toFixed(5)}#map=16/${f.lat.toFixed(5)}/${f.lon.toFixed(5)}`);
  }
  if (f.watch) {
    lines.push('');
    lines.push(`Follow them live here: ${f.watch}`);
  }
  lines.push('');
  lines.push('If you cannot reach them, consider calling emergency services with the position above.');
  lines.push('— Atlas Guardian (automatic crash detection)');
  return { subject: `⚠️ ${who} may need help — Atlas Guardian alert`, text: lines.join('\n') };
}

/* --------------------- Atlas community clip channel ---------------------- */

/** Caps for community dashcam submissions — enforced server-side. */
export function validateClipSubmission(f: { size?: number; contentType?: string; durS?: number }): { ok: boolean; reason: string } {
  const size = Number(f.size) || 0;
  if (size <= 0) return { ok: false, reason: 'empty file' };
  if (size > 200 * 1024 * 1024) return { ok: false, reason: 'clip too large (200MB max)' };
  if (!/^video\/(webm|mp4)$/.test(String(f.contentType || ''))) return { ok: false, reason: 'not a video' };
  const dur = Number(f.durS) || 0;
  if (dur > 600) return { ok: false, reason: 'clip too long (10 min max)' };
  return { ok: true, reason: '' };
}

/** YouTube metadata for a submitted clip. Uploaded UNLISTED — the channel
 * owner reviews and publishes the good ones; nothing goes public unseen. */
export function ytClipMeta(clip: { t?: number; durS?: number }, now: Date = new Date()): {
  snippet: { title: string; description: string; tags: string[]; categoryId: string };
  status: { privacyStatus: string; selfDeclaredMadeForKids: boolean };
} {
  const when = new Date(Number(clip.t) || now.getTime());
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getUTCFullYear()}-${pad(when.getUTCMonth() + 1)}-${pad(when.getUTCDate())} ${pad(when.getUTCHours())}:${pad(when.getUTCMinutes())} UTC`;
  const dur = Math.max(0, Math.round(Number(clip.durS) || 0));
  return {
    snippet: {
      title: `Atlas dashcam — ${stamp}`,
      description: [
        `Dashcam clip recorded with Atlas (https://apexvip.uk/atlas/)` ,
        `Length: ${Math.floor(dur / 60)}:${pad(dur % 60)}`,
        '',
        'Submitted by an Atlas driver and published after review.',
        'Atlas — your own satnav. No account, no tracking, works offline.',
      ].join('\n'),
      tags: ['Atlas', 'dashcam', 'satnav', 'driving'],
      categoryId: '2', // Autos & Vehicles
    },
    status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false },
  };
}

// ── Stripe booking payments ──────────────────────────────────────────────────
// Card holds expire after about 7 days, so a fare can only be authorized close
// to the journey. Further out, the card is saved and authorized nearer the time
// by the scheduled authorizer.

/** Days ahead of pickup within which a fare is authorized at booking. */
export const STRIPE_AUTH_AT_BOOKING_DAYS = 5;
/** Hours ahead of pickup at which a saved card is authorized. */
export const STRIPE_AUTH_AHEAD_HOURS = 48;
/** Free-cancellation window before pickup, per the published policy. */
export const FREE_CANCEL_HOURS = 24;
/** Fee as a percentage of the fare for a cancellation inside the window. */
export const LATE_CANCEL_FEE_PCT = 50;

/**
 * Pickup instant from a booking's `date` (YYYY-MM-DD) and `time` (HH:MM), or
 * null when the date is missing or unparseable. Read as UTC: the London
 * offset is at most an hour, which none of the windows above are sensitive to.
 */
export function pickupAt(date: unknown, time: unknown): Date | null {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const t = typeof time === 'string' && /^\d{1,2}:\d{2}$/.test(time.trim()) ? time.trim().padStart(5, '0') : '12:00';
  const d = new Date(`${date}T${t}:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 'payment' (authorize now) or 'setup' (save the card, authorize later). */
export function stripeCheckoutMode(date: unknown, time: unknown, now: Date = new Date()): 'payment' | 'setup' {
  const at = pickupAt(date, time);
  if (!at) return 'payment';
  return at.getTime() - now.getTime() > STRIPE_AUTH_AT_BOOKING_DAYS * 86400000 ? 'setup' : 'payment';
}

/** Whether a saved-card booking is now close enough to authorize. */
export function dueForAuthorization(date: unknown, time: unknown, now: Date = new Date()): boolean {
  const at = pickupAt(date, time);
  if (!at) return true;
  return at.getTime() - now.getTime() <= STRIPE_AUTH_AHEAD_HOURS * 3600000;
}

/**
 * The card amount a booking must be covered by, in pence: its own fare, or for
 * a convoy's lead van the larger of its fare and the party total, less the
 * ApexCoin actually redeemed (read from the coin ledger, never the booking).
 * Taking the larger means a client-written total can only raise the bar.
 */
export function expectedCashMinor(
  b: { price?: unknown; convoyTotal?: unknown; convoyId?: unknown; convoyVan?: unknown },
  coinsRedeemed = 0,
): number {
  const price = Number(b.price) || 0;
  const isLead = !!b.convoyId && Number(b.convoyVan) === 1;
  const total = isLead ? Math.max(price, Number(b.convoyTotal) || 0) : price;
  const coins = Math.max(0, Number(coinsRedeemed) || 0);
  return Math.max(0, Math.round((total - coins) * 100));
}

/**
 * The pickup time to act on: the earlier of the one fixed at checkout and the
 * booking's current date/time, so editing the booking can never push back an
 * authorization or move a cancellation outside the fee window.
 */
export function trustedPickupAt(fixedMs: unknown, date: unknown, time: unknown): Date | null {
  const fixed = Number(fixedMs) > 0 ? new Date(Number(fixedMs)) : null;
  const now = pickupAt(date, time);
  if (fixed && now) return fixed.getTime() <= now.getTime() ? fixed : now;
  return fixed || now;
}

/**
 * What a cancellation does to the payment: 'release' frees the hold (outside
 * the free window, or cancelled by the operations team); 'fee_review' keeps it
 * for the team to charge the late-cancellation fee or release. Only the team
 * can mark a cancellation as theirs ('ops'); anything else follows the window.
 */
export function cancellationOutcome(
  pickup: Date | null, cancelledAt: Date, cancelledBy: unknown,
): 'release' | 'fee_review' {
  if (cancelledBy === 'ops' || !pickup) return 'release';
  return pickup.getTime() - cancelledAt.getTime() >= FREE_CANCEL_HOURS * 3600000 ? 'release' : 'fee_review';
}

/** The late-cancellation fee in pence for an authorized amount. */
export function lateCancelFeeMinor(authorizedMinor: number): number {
  return Math.round((Math.max(0, authorizedMinor) * LATE_CANCEL_FEE_PCT) / 100);
}

// ── Repeat journeys ──────────────────────────────────────────────────────────
// A client can ask for a card-paid journey to repeat. Each repeat is booked
// REPEAT_BOOK_AHEAD_HOURS before pickup, at the first journey's fare, with a
// hold on the card that paid for it (see bookRepeatJourneys).

export const REPEAT_FREQS = ['weekly', 'weekdays', 'monthly'] as const;
export type RepeatFreq = (typeof REPEAT_FREQS)[number];
/** Hours before pickup at which a repeat is booked and its card held. */
export const REPEAT_BOOK_AHEAD_HOURS = 72;
/** Declined repeats in a row before the series stops. */
export const REPEAT_MAX_FAILURES = 2;

export function isRepeatFreq(v: unknown): v is RepeatFreq {
  return typeof v === 'string' && (REPEAT_FREQS as readonly string[]).includes(v);
}

function ymdUTC(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseYmd(s: unknown): Date | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || ymdUTC(d) !== s ? null : d;
}

/**
 * The date after `from` in the series. Weekly adds seven days, weekdays skips
 * Saturday and Sunday, and monthly keeps the first journey's day of the month
 * (`anchorDay`), moved back to the last day of a shorter month.
 */
export function nextRepeatDate(freq: RepeatFreq, from: string, anchorDay?: number): string | null {
  const d = parseYmd(from);
  if (!d) return null;
  if (freq === 'weekly') {
    d.setUTCDate(d.getUTCDate() + 7);
  } else if (freq === 'weekdays') {
    do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  } else {
    const day = Number(anchorDay) >= 1 && Number(anchorDay) <= 31 ? Math.floor(Number(anchorDay)) : d.getUTCDate();
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return ymdUTC(new Date(Date.UTC(y, m, Math.min(day, last))));
  }
  return ymdUTC(d);
}

/**
 * The next date in the series after `lastDate` whose pickup is still ahead of
 * `now`. Dates already gone by (the job did not run) are skipped, never booked.
 */
export function upcomingRepeatDate(
  freq: RepeatFreq, lastDate: string, time: unknown, now: Date, anchorDay?: number,
): string | null {
  let d = lastDate;
  for (let i = 0; i < 400; i++) {
    const n = nextRepeatDate(freq, d, anchorDay);
    if (!n) return null;
    const at = pickupAt(n, time);
    if (at && at.getTime() > now.getTime()) return n;
    d = n;
  }
  return null;
}

/** Whether a repeat on `date` at `time` is close enough to book now. */
export function repeatDue(date: string, time: unknown, now: Date): boolean {
  const at = pickupAt(date, time);
  return !!at && at.getTime() - now.getTime() <= REPEAT_BOOK_AHEAD_HOURS * 3600000;
}

/** The booking reference for a repeat: the first journey's, plus the date. */
export function repeatRef(sourceRef: unknown, date: string): string {
  const base = (typeof sourceRef === 'string' && sourceRef.trim() ? sourceRef.trim() : 'APX').slice(0, 24);
  return `${base}-${date.slice(2).replace(/-/g, '')}`;
}

/**
 * Why a first journey cannot repeat, or '' when it can. 'wait' means its
 * payment has not been checked yet, so try again on the next run.
 */
export function repeatSourceProblem(
  b: Record<string, unknown> | null | undefined, clientId: unknown,
): string {
  if (!b) return 'The first journey was not found.';
  if (!clientId || b.clientId !== clientId) return 'The first journey belongs to another account.';
  if (b.status === 'cancelled') return 'The first journey was cancelled.';
  if (b.convoyId) return 'Journeys with more than one vehicle cannot repeat.';
  if (b.fareFlagged === true || b.paymentStatus === 'review') return 'The first journey is being reviewed by our team.';
  if (!parseYmd(b.date) || typeof b.time !== 'string' || !/^\d{1,2}:\d{2}$/.test(b.time.trim())) {
    return 'The first journey has no fixed date and time to repeat.';
  }
  if (b.paymentStatus === 'unverified') return 'wait';
  if (b.paymentProvider !== 'stripe' || b.paymentVerified !== true) return 'Repeats need the first journey to be paid by card.';
  if (!b.stripeCustomerId || !b.stripePaymentMethodId) return 'No saved card was found for the first journey.';
  return '';
}

/** A repeat's date and time for messages, e.g. "Mon 28 Dec at 07:30". */
export function repeatWhen(date: string, time: unknown): string {
  const d = parseYmd(date);
  const day = d ? d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : date;
  return typeof time === 'string' && time.trim() ? `${day} at ${time.trim()}` : day;
}

/** Booking fields a repeat copies from the first journey, as written. */
const REPEAT_COPY_FIELDS = [
  'clientId', 'clientName', 'clientEmail', 'clientPhone',
  'serviceType', 'serviceLabel', 'pickup', 'dropoff', 'airport', 'flight', 'time',
  'vehicle', 'vehicleId', 'passengers', 'duration', 'hours', 'congestionCharge',
  'location', 'concierge', 'paMode', 'paPassenger', 'cabinPrefs', 'costCode',
] as const;

/**
 * The bookings/ document for one repeat. The fare is the first journey's
 * before any voucher (a voucher is for one journey, and ApexCoin are applied
 * per booking), so the card is held for the full fare. The caller adds the
 * Stripe hold and createdAt.
 */
export function repeatBookingPayload(
  src: Record<string, unknown>, date: string, ref: string, scheduleId: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of REPEAT_COPY_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  const fare = round2(src.voucherCode ? (Number(src.baseFare) || Number(src.price) || 0) : (Number(src.price) || 0));
  return {
    ...out,
    ref,
    date,
    price: fare,
    baseFare: fare,
    discount: 0,
    vat: Math.round(fare / 6),
    apexRedeemed: 0,
    promoApplied: false,
    status: 'confirmed',
    squarePaymentId: null,
    paymentProvider: 'stripe',
    stripePaymentIntentId: null,
    stripeSetupIntentId: null,
    paymentStatus: 'authorized',
    driverName: '',
    driverRating: null,
    driverPlate: '',
    repeatOf: scheduleId,
    repeatSourceRef: typeof src.ref === 'string' ? src.ref : '',
  };
}

// ── Cabin preferences ──────────────────────────────────────────────────────
// The client's own choices from Journey preferences, carried on the booking
// for the chauffeur's brief. Mirrors apexvip-web/src/trips/cabinPrefs.ts.
export const CABIN_PREF_OPTIONS: Record<string, readonly string[]> = {
  temperature: ['cool', 'neutral', 'warm'],
  music: ['jazz', 'classical', 'pop', 'hip-hop', 'silence'],
  convo: ['friendly', 'professional', 'silent'],
  newspaper: ['ft', 'times', 'telegraph', 'none'],
};

/** Keep only known keys with allowed values; null when nothing was chosen. */
export function cleanCabinPrefs(raw: unknown): Record<string, string | true> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: Record<string, string | true> = {};
  for (const [key, allowed] of Object.entries(CABIN_PREF_OPTIONS)) {
    const v = src[key];
    if (typeof v === 'string' && allowed.includes(v)) out[key] = v;
  }
  if (src.discrete === true) out.discrete = true;
  return Object.keys(out).length ? out : null;
}

/** A secret stored as the placeholder `unset` (or left blank) reads as not
 *  configured. Firebase refuses to deploy while any secret a function names
 *  is missing, so features not in use get a placeholder; this keeps their
 *  "not configured" fallbacks working instead of calling out with junk. */
export function configuredSecret(raw: unknown): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return v.toLowerCase() === 'unset' ? '' : v;
}

/** Read a Firebase secret param through configuredSecret. */
export function secretValue(s: { value(): string }): string {
  return configuredSecret(s.value());
}

// ── Vouchers ────────────────────────────────────────────────────────────────
// Codes the operations team creates in the admin console (vouchers/{CODE}) and
// gives to people: a percentage or a fixed amount off one booking. The client
// asks checkVoucher before applying one; onBookingCreated counts the use and
// checks the booking's discount against the voucher.

export type VoucherKind = 'percent' | 'amount';

export interface VoucherDoc {
  kind?: unknown;
  value?: unknown;
  /** How many bookings may use the code; 0 or absent means no limit. */
  maxUses?: unknown;
  used?: unknown;
  /** Last day the code works (YYYY-MM-DD, Europe/London), or empty. */
  expires?: unknown;
  active?: unknown;
  /** Each account may use the code once (default true). */
  oncePerClient?: unknown;
}

/** Codes are upper case letters, digits and dashes, at most 24 long. */
export function normalizeVoucherCode(raw: unknown): string {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

/** A well-formed code: 3–24 characters, starting with a letter or digit. */
export function validVoucherCode(code: string): boolean {
  return /^[A-Z0-9][A-Z0-9-]{2,23}$/.test(code);
}

/** Today's date in London as YYYY-MM-DD. */
export function londonToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Why a voucher can't be used right now, or '' when it can. */
export function voucherProblem(v: VoucherDoc | null | undefined, today: string): '' | 'not_found' | 'inactive' | 'invalid' | 'expired' | 'used_up' {
  if (!v) return 'not_found';
  if (v.active === false) return 'inactive';
  const value = Number(v.value);
  if ((v.kind !== 'percent' && v.kind !== 'amount') || !(value > 0)) return 'invalid';
  if (v.kind === 'percent' && value > 100) return 'invalid';
  const exp = typeof v.expires === 'string' ? v.expires : '';
  if (exp && today > exp) return 'expired';
  const max = Math.max(0, Math.floor(Number(v.maxUses) || 0));
  if (max > 0 && (Number(v.used) || 0) >= max) return 'used_up';
  return '';
}

/** What a client is told when a code can't be used. */
export function voucherMessage(problem: string): string {
  switch (problem) {
    case 'expired': return 'This voucher has expired';
    case 'used_up': return 'This voucher has already been used';
    case 'already_used': return "You've already used this voucher";
    case 'inactive': return 'This voucher is no longer active';
    default: return "That code isn't valid";
  }
}

/** The discount a voucher gives on a fare, in pounds: a percentage rounded to
 *  the nearest pound, or a fixed amount; never more than the fare. */
export function voucherDiscount(v: VoucherDoc, base: number): number {
  const b = Math.max(0, Number(base) || 0);
  const val = Math.max(0, Number(v.value) || 0);
  if (v.kind === 'percent') return Math.min(b, Math.round((b * Math.min(100, val)) / 100));
  if (v.kind === 'amount') return Math.min(b, round2(val));
  return 0;
}

/** How a voucher reads to a client: "20% off" or "£25 off". */
export function voucherLabel(v: VoucherDoc): string {
  const val = Number(v.value) || 0;
  if (v.kind === 'percent') return `${val}% off`;
  return `£${Number.isInteger(val) ? val : val.toFixed(2)} off`;
}

/**
 * Check a booking's fare against the voucher it names. `party` sums every van
 * of a convoy (or is the one booking): base fare before the voucher, the
 * discount taken, and the price left to pay. £1 of rounding is allowed.
 * Returns '' when the fare is consistent with the voucher.
 */
export function voucherFareProblem(v: VoucherDoc, party: { base: number; discount: number; price: number }): string {
  const base = Math.max(0, Number(party.base) || 0);
  const discount = Math.max(0, Number(party.discount) || 0);
  const price = Number(party.price) || 0;
  const allowed = voucherDiscount(v, base);
  if (discount > allowed + 1) return `discount £${round2(discount)} is more than the voucher allows (£${allowed})`;
  if (price + 1 < base - discount) return `price £${round2(price)} is below the fare after the voucher (£${round2(base - discount)})`;
  return '';
}

// ── Driver payouts from each trip's card payment ────────────────────────────
// A completed card trip pays its driver straight from that trip's charge
// (a Stripe transfer with source_transaction), so the money moves even while
// the charge is still settling. Anything that can't be paid that way (cash,
// Square, vouchers, ApexCoin cash-outs) is paid from the Stripe balance.

/** Pounds to pence, whole and never negative; junk counts as 0. */
export function toMinor(amount: unknown): number {
  const n = Number(amount);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

/** settings/business.autoDriverPayouts: on unless the team turns it off. */
export function autoPayoutsOn(settings: { autoDriverPayouts?: unknown } | null | undefined): boolean {
  return !settings || settings.autoDriverPayouts !== false;
}

export interface ConnectAccountLike {
  details_submitted?: boolean | null;
  payouts_enabled?: boolean | null;
  capabilities?: { transfers?: string | null } | null;
}

/**
 * What a driver's Stripe Express account can do. Money can be sent to it once
 * the transfers capability is active; it reaches their bank once payouts are
 * enabled (until then it waits safely in their Stripe balance).
 */
export function connectAccountState(a: ConnectAccountLike | null | undefined): {
  status: 'active' | 'restricted' | 'onboarding';
  detailsSubmitted: boolean; payoutsEnabled: boolean; transfersActive: boolean;
} {
  const detailsSubmitted = !!(a && a.details_submitted);
  const payoutsEnabled = detailsSubmitted && !!(a && a.payouts_enabled);
  const transfersActive = detailsSubmitted && !!(a && a.capabilities && a.capabilities.transfers === 'active');
  const status = payoutsEnabled && transfersActive ? 'active' : detailsSubmitted ? 'restricted' : 'onboarding';
  return { status, detailsSubmitted, payoutsEnabled, transfersActive };
}

/** A payout account made while Stripe ran in mock mode is not a real account. */
export function liveAccountId(p: { accountId?: unknown; mock?: unknown } | null | undefined): string {
  const id = p && typeof p.accountId === 'string' ? p.accountId : '';
  if (!id || (p && p.mock === true) || id.startsWith('acct_mock_')) return '';
  return id;
}

export interface SettlementRow {
  id: string;
  amountMinor: number;
  /** The trip's card charge, when it has one. */
  charge?: string | null;
  /** What is left of that charge to transfer from, in pence. */
  chargeLeftMinor?: number;
}

/**
 * Split owed rows into ones paid from their own trip's charge and the rest,
 * paid together from the Stripe balance. Rows sharing a charge (a convoy's
 * vans all draw on the lead van's payment) never take more than it holds.
 */
export function planSettlement(rows: SettlementRow[]): {
  fromCharge: { id: string; amountMinor: number; charge: string }[];
  fromBalance: { ids: string[]; amountMinor: number };
} {
  const left = new Map<string, number>();
  const fromCharge: { id: string; amountMinor: number; charge: string }[] = [];
  const fromBalance = { ids: [] as string[], amountMinor: 0 };
  for (const r of rows) {
    const amount = Math.max(0, Math.round(Number(r.amountMinor) || 0));
    if (amount <= 0) continue;
    if (r.charge) {
      if (!left.has(r.charge)) left.set(r.charge, Math.max(0, Math.round(Number(r.chargeLeftMinor) || 0)));
      const room = left.get(r.charge) as number;
      if (amount <= room) {
        left.set(r.charge, room - amount);
        fromCharge.push({ id: r.id, amountMinor: amount, charge: r.charge });
        continue;
      }
    }
    fromBalance.ids.push(r.id);
    fromBalance.amountMinor += amount;
  }
  return { fromCharge, fromBalance };
}

// ── Driver accounts ─────────────────────────────────────────────────────────
// What the team enters in the admin console's Add Driver form, cleaned.
export interface DriverInvite { name: string; email: string; phone: string; vehicle: string; reg: string }

/**
 * Check and tidy the Add Driver form. Returns the cleaned details, or the
 * first problem in words the team can act on.
 */
export function cleanDriverInvite(input: unknown): { ok: true; invite: DriverInvite } | { ok: false; problem: string } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim();
  const name = text(o.name);
  if (name.length < 2) return { ok: false, problem: "Enter the driver's full name." };
  if (name.length > 80) return { ok: false, problem: 'That name is too long. The most is 80 characters.' };
  const email = text(o.email).toLowerCase();
  if (!email) return { ok: false, problem: "Enter the driver's email address. It's what they sign in with." };
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[a-z]{2,}$/i.test(email)) {
    return { ok: false, problem: "That email address doesn't look right." };
  }
  const rawPhone = text(o.phone);
  const phone = rawPhone.replace(/[\s().-]/g, '');
  if (phone && !/^\+?\d{7,15}$/.test(phone)) return { ok: false, problem: "That phone number doesn't look right." };
  const vehicle = text(o.vehicle);
  if (vehicle.length > 40) return { ok: false, problem: 'The vehicle name is too long. The most is 40 characters.' };
  const reg = text(o.reg).toUpperCase();
  if (reg && !/^[A-Z0-9 ]{2,10}$/.test(reg)) return { ok: false, problem: "That number plate doesn't look right." };
  return { ok: true, invite: { name, email, phone, vehicle, reg } };
}

// ── Gift cards ──────────────────────────────────────────────────────────────
// A client pays for a gift by card (an ordinary, captured payment). Once Stripe
// says it succeeded, the server issues a single-use amount voucher
// (vouchers/GIFT-XXXX-XXXX) worth what was paid, which the recipient enters at
// checkout like any other voucher.
export const GIFT_METADATA_KIND = 'apexvip_gift';
export const GIFT_MIN_GBP = 25;
export const GIFT_MAX_GBP = 1000;
export const GIFT_VALID_YEARS = 2;
const GIFT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letters: no 0/O or 1/I

/** A gift amount: whole pounds from £25 to £1,000, else 0. */
export function giftAmount(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= GIFT_MIN_GBP && n <= GIFT_MAX_GBP ? n : 0;
}

/** GIFT-XXXX-XXXX from 8 random bytes (40 bits). */
export function giftCode(bytes: ArrayLike<number>): string {
  if (!bytes || bytes.length < 8) throw new Error('giftCode needs 8 random bytes');
  let s = '';
  for (let i = 0; i < 8; i++) s += GIFT_ALPHABET[bytes[i] & 31];
  return `GIFT-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** The last day a gift works: the same date `years` on (29 Feb → 28 Feb). */
export function giftExpiry(todayIso: string, years: number = GIFT_VALID_YEARS): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIso);
  if (!m) throw new Error('giftExpiry needs YYYY-MM-DD');
  const y = Number(m[1]) + years, mo = m[2];
  let d = m[3];
  if (mo === '02' && d === '29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) d = '28';
  return `${y}-${mo}-${d}`;
}

export interface GiftIntent {
  status?: string;
  amount?: number;
  amount_received?: number;
  currency?: string;
  metadata?: Record<string, string> | null;
}

/**
 * Whether a gift's payment lets the voucher be issued: '' when paid in full
 * by this buyer for this amount, 'pending' while the payment is unfinished,
 * 'failed' when it was cancelled, or 'mismatch' when the payment is for
 * something else.
 */
export function giftIntentProblem(pi: GiftIntent, gift: { buyerId?: unknown; amount?: unknown }): '' | 'pending' | 'failed' | 'mismatch' {
  const m = pi.metadata || {};
  const amountMinor = Math.round((Number(gift.amount) || 0) * 100);
  if (m.kind !== GIFT_METADATA_KIND || !gift.buyerId || m.uid !== gift.buyerId || m.amountMinor !== String(amountMinor)) return 'mismatch';
  if (String(pi.currency || '').toLowerCase() !== 'gbp' || Number(pi.amount) !== amountMinor) return 'mismatch';
  if (pi.status === 'canceled') return 'failed';
  if (pi.status !== 'succeeded') return 'pending';
  return Number(pi.amount_received) >= amountMinor ? '' : 'mismatch';
}
