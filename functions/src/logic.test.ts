/**
 * Unit tests for the pure backend logic (functions/src/logic.ts).
 * Run: `npm test` (node --test with TypeScript type-stripping).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as vm from 'node:vm';
import {
  bookingNeedsDriver, openJobCloseReason, OPEN_JOB_GRACE_MS,
  jobAlertRecipients, jobAlertMessage, moneyLabel, shortPlace, jobWhen,
  inQuietHours, localMinutes, hhmmMinutes, quietHoursSetting, marketTimeZone, DEFAULT_QUIET_HOURS,
  cleanDriverInvite,
  round5, isoPlusDays, computeFareBounds, driverEarning, dispatchPay, congestionPass, MAX_CONGESTION_PASS,
  bookingEvent, bookingMessage, daysUntil, shouldRemind, flightHHMM,
  normalizeCommissionPct, clientCoinsEarned, driverCoinsEarned,
  clampCoinRedemption, round2, coinEarnRates, apexTierForBalance,
  bonusMonthKey, monthlyBonusForBalance, qualifiesForRatingBonus, milestoneBonusAt,
  makeProCode, validProCode, atlasProEmail, guardianEmail, validateClipSubmission, ytClipMeta,
  configuredSecret, secretValue,
  pickupAt, stripeCheckoutMode, dueForAuthorization, expectedCashMinor,
  cancellationOutcome, lateCancelFeeMinor, trustedPickupAt,
  normalizeVoucherCode, validVoucherCode, londonToday, voucherProblem, voucherMessage,
  toMinor, autoPayoutsOn, connectAccountState, liveAccountId, planSettlement,
  voucherDiscount, voucherLabel, voucherFareProblem,
  REPEAT_BOOK_AHEAD_HOURS, isRepeatFreq, nextRepeatDate, upcomingRepeatDate, repeatDue, repeatRef,
  repeatSourceProblem, repeatBookingPayload, repeatWhen,
  cleanCabinPrefs,
  giftAmount, giftCode, giftExpiry, giftIntentProblem, GIFT_METADATA_KIND,
} from './logic.ts';

test('ApexCoin earn rates: tiered % for clients, flat % at 2dp for drivers', () => {
  assert.equal(clientCoinsEarned(200), 6); // Bronze default 3%
  assert.equal(clientCoinsEarned(185, 5), 9); // Gold rate
  assert.equal(clientCoinsEarned(190, 5), 10);
  assert.equal(clientCoinsEarned(0, 6), 0);
  assert.equal(clientCoinsEarned(-40, 6), 0);
  assert.equal(clientCoinsEarned(200, NaN), 6); // junk rate → Bronze default
  assert.equal(driverCoinsEarned(152), 3.04); // default 2%
  assert.equal(driverCoinsEarned(95.55), 1.91);
  assert.equal(driverCoinsEarned(152, 3), 4.56);
  assert.equal(driverCoinsEarned(NaN), 0);
});

test('coinEarnRates + apexTierForBalance mirror the engine', () => {
  assert.deepEqual(coinEarnRates(null), { tiers: { Bronze: 3, Silver: 4, Gold: 5, Platinum: 6 }, driverPct: 2 });
  const tuned = coinEarnRates({ silverPct: 4.5, platinumPct: 99, driverPct: 'x' as unknown as number });
  assert.equal(tuned.tiers.Silver, 4.5);
  assert.equal(tuned.tiers.Platinum, 20); // clamped
  assert.equal(tuned.driverPct, 2); // junk → default
  assert.equal(apexTierForBalance(0), 'Bronze');
  assert.equal(apexTierForBalance(500), 'Silver');
  assert.equal(apexTierForBalance(2000), 'Gold');
  assert.equal(apexTierForBalance(5000), 'Platinum');
});

test('clampCoinRedemption: whole coins, never beyond the balance, junk-safe', () => {
  assert.equal(clampCoinRedemption(60, 100), 60);
  assert.equal(clampCoinRedemption(500, 95), 95);
  assert.equal(clampCoinRedemption(42.9, 100), 42);
  assert.equal(clampCoinRedemption(10, 42.75), 10);
  assert.equal(clampCoinRedemption(-5, 100), 0);
  assert.equal(clampCoinRedemption('junk', 100), 0);
  assert.equal(clampCoinRedemption(10, -3), 0);
});

test('round2 avoids float drift', () => {
  assert.equal(round2(0.1 + 0.2), 0.3);
  assert.equal(round2(3.045), 3.05);
});

test('round5 rounds to the nearest £5', () => {
  assert.equal(round5(12), 10);
  assert.equal(round5(13), 15);
  assert.equal(round5(995.4), 995);
});

test('isoPlusDays adds days and stays on the calendar', () => {
  assert.equal(isoPlusDays('2026-07-03', 2), '2026-07-05');
  assert.equal(isoPlusDays('2026-07-30', 3), '2026-08-02');
});

test('computeFareBounds: defaults', () => {
  assert.deepEqual(computeFareBounds({}), { floor: 19, ceiling: 3605 });
});

test('computeFareBounds: custom rate card', () => {
  assert.deepEqual(
    computeFareBounds({ min_fare_s: 50, min_fare_v: 60, day_v: 600, hourly_v_rate: 80, peak_surcharge_pct: 20 }),
    { floor: 25, ceiling: 3956 },
  );
});

test('driverEarning is 80%, baseFare preferred over price', () => {
  assert.equal(driverEarning({ baseFare: 100 }), 80);
  assert.equal(driverEarning({ price: 50 }), 40);
  assert.equal(driverEarning({ baseFare: 100, price: 50 }), 80);
  assert.equal(driverEarning({}), 0);
});

test('the congestion charge goes to the driver in full, capped', () => {
  // £118 fare including £18 charge: 80% of £100 + £18.
  assert.equal(driverEarning({ baseFare: 118, congestionCharge: 18 }), 98);
  assert.equal(dispatchPay({ baseFare: 118, congestionCharge: 18 }), 98);
  assert.equal(driverEarning({ baseFare: 118, congestionCharge: 18 }, 10), 108);
  // Junk or none: the plain split.
  assert.equal(driverEarning({ baseFare: 100, congestionCharge: -5 }), 80);
  assert.equal(driverEarning({ baseFare: 100, congestionCharge: 'x' as never }), 80);
  // Client-written, so capped at £30 and never more than the fare.
  assert.equal(congestionPass({ congestionCharge: 500 }, 1000), MAX_CONGESTION_PASS);
  assert.equal(driverEarning({ baseFare: 1000, congestionCharge: 500 }), Math.round(970 * 0.8 + 30));
  assert.equal(driverEarning({ baseFare: 10, congestionCharge: 18 }), 10);
});

test('dispatchPay is 80% with a £95 default base', () => {
  assert.equal(dispatchPay({}), 76);
  assert.equal(dispatchPay({ baseFare: 200 }), 160);
});

test('subscription-model commission is adjustable and clamped to 0–50', () => {
  assert.equal(driverEarning({ baseFare: 100 }, 10), 90);   // admin sets 10%
  assert.equal(driverEarning({ baseFare: 100 }, 0), 100);   // pure subscription, 0% cut
  assert.equal(driverEarning({ baseFare: 100 }, 99), 50);   // clamped at 50
  assert.equal(driverEarning({ baseFare: 100 }, -5), 100);  // clamped at 0
  assert.equal(driverEarning({ baseFare: 100 }, NaN), 80);  // junk → default 20%
  assert.equal(dispatchPay({ baseFare: 200 }, 10), 180);
  assert.equal(normalizeCommissionPct(undefined), 20);
});

test('bookingNeedsDriver: open statuses with nobody assigned', () => {
  assert.equal(bookingNeedsDriver({ status: 'confirmed' }), true);
  assert.equal(bookingNeedsDriver({ status: 'offered' }), true);
  assert.equal(bookingNeedsDriver({}), true, 'no status yet');
  assert.equal(bookingNeedsDriver({ status: 'accepted', driverId: 'd1' }), false);
  assert.equal(bookingNeedsDriver({ status: 'confirmed', driverId: 'd1' }), false, 'driver set');
  assert.equal(bookingNeedsDriver({ status: 'confirmed', fareFlagged: true }), false, 'flagged');
  for (const st of ['en_route', 'arrived', 'onboard', 'completed', 'cancelled']) assert.equal(bookingNeedsDriver({ status: st }), false, st);
  assert.equal(bookingNeedsDriver(null), false);
});

test('openJobCloseReason: why a job comes off the Available list', () => {
  const now = Date.parse('2026-12-14T16:46:00Z');
  const job = {};
  assert.equal(openJobCloseReason(null, job, now), 'booking deleted');
  assert.equal(openJobCloseReason({ status: 'completed' }, job, now), 'booking completed');
  assert.equal(openJobCloseReason({ status: 'accepted', driverId: 'd1' }, job, now), 'booking accepted');
  assert.equal(openJobCloseReason({ status: 'confirmed', driverId: 'd1' }, job, now), 'driver assigned');
  assert.equal(openJobCloseReason({ status: 'confirmed', fareFlagged: true }, job, now), 'booking flagged for review');
  // Pickup time: open until the grace period has passed.
  assert.equal(openJobCloseReason({ status: 'confirmed', date: '2026-12-14', time: '17:00' }, job, now), null, 'later today');
  assert.equal(openJobCloseReason({ status: 'confirmed', date: '2026-12-15', time: '09:00' }, job, now), null, 'tomorrow');
  assert.equal(openJobCloseReason({ status: 'confirmed', date: '2026-12-14', time: '15:30' }, job, now), null, 'just inside the grace period');
  assert.equal(openJobCloseReason({ status: 'confirmed', date: '2026-12-14', time: '14:00' }, job, now), 'pickup time passed');
  assert.equal(openJobCloseReason({ status: 'confirmed', date: '2026-12-10', time: '17:00' }, job, now), 'pickup time passed', 'days ago');
  assert.equal(OPEN_JOB_GRACE_MS, 2 * 3600000);
  // No time: read as midday.
  assert.equal(openJobCloseReason({ status: 'confirmed', date: '2026-12-13', time: 'Now' }, job, now), 'pickup time passed');
  // The open job's own date when the booking has none.
  assert.equal(openJobCloseReason({ status: 'confirmed' }, { date: '2026-12-01', time: '10:00' }, now), 'pickup time passed');
  // No date anywhere: by when it was offered.
  assert.equal(openJobCloseReason({ status: 'confirmed' }, { createdAtMs: now - 13 * 3600000 }, now), 'no pickup date, offered over 12 hours ago');
  assert.equal(openJobCloseReason({ status: 'confirmed' }, { createdAtMs: now - 3600000 }, now), null);
  assert.equal(openJobCloseReason({ status: 'confirmed' }, {}, now), null, 'nothing to go on: left open');
});

test('bookingEvent: create / delete / status transitions', () => {
  assert.equal(bookingEvent(null, { status: 'pending' }), 'received');
  assert.equal(bookingEvent({ status: 'pending' }, null), null);
  assert.equal(bookingEvent({ status: 'pending' }, { status: 'confirmed' }), 'confirmed');
  // The driver app's vocabulary: assigned → 'accepted', sets off →
  // 'en_route', at pickup → 'arrived'. One message each, never "on the way" twice.
  assert.equal(bookingEvent({ status: 'confirmed' }, { status: 'accepted' }), 'driver_assigned');
  assert.equal(bookingEvent({ status: 'accepted' }, { status: 'en_route' }), 'en_route');
  assert.equal(bookingEvent({ status: 'en_route' }, { status: 'arrived' }), 'arrived');
  assert.equal(bookingEvent({ status: 'accepted' }, { status: 'arrived' }), 'arrived');
  assert.equal(bookingEvent({ status: 'confirmed' }, { status: 'en_route' }), 'en_route');
  assert.equal(bookingEvent({ status: 'confirmed' }, { status: 'arriving' }), 'en_route');
  assert.equal(bookingEvent({ status: 'en_route' }, { status: 'completed' }), 'completed');
  assert.equal(bookingEvent({ status: 'pending' }, { status: 'cancelled' }), 'cancelled');
  assert.equal(bookingEvent({ status: 'pending' }, { status: 'pending' }), null); // no change
});

test('bookingEvent: driver assigned by name appearing', () => {
  assert.equal(bookingEvent({ status: 'confirmed' }, { status: 'confirmed', driverName: 'Sam' }), 'driver_assigned');
});

test('bookingMessage builds subject + body, unknown → null', () => {
  const [subject, body] = bookingMessage('received', { ref: 'APX-1', pickup: 'Mayfair', airport: 'Heathrow T5', date: '2026-07-01', time: '9am' })!;
  assert.match(subject, /received your booking/i);
  assert.match(body, /APX-1/);
  assert.match(body, /Mayfair → Heathrow T5/);
  assert.equal(bookingMessage('nonsense', {}), null);
  const [arrSubject, arrBody] = bookingMessage('arrived', { ref: 'APX-2', pickup: 'Mayfair', driverName: 'Sam', vehicle: 'V-Class' })!;
  assert.match(arrSubject, /has arrived/i);
  assert.equal(arrBody, 'Sam has arrived at Mayfair for booking APX-2 in a V-Class.');
});

test('daysUntil from a fixed clock', () => {
  const now = new Date('2026-06-29T12:00:00Z');
  assert.equal(daysUntil('2026-06-30', now), 1);
  assert.equal(daysUntil('2026-06-29', now), 0);
  assert.equal(daysUntil('2026-06-22', now), -7);
  assert.equal(daysUntil('not-a-date', now), null);
  assert.equal(daysUntil(undefined, now), null);
});

test('shouldRemind: milestones and weekly-after-expiry', () => {
  for (const d of [30, 14, 7, 3, 1, 0]) assert.equal(shouldRemind(d), true);
  assert.equal(shouldRemind(29), false);
  assert.equal(shouldRemind(-7), true);  // a week overdue
  assert.equal(shouldRemind(-14), true);
  assert.equal(shouldRemind(-3), false); // not a weekly mark
  assert.equal(shouldRemind(null), false);
});

test('flightHHMM extracts HH:MM from an ISO datetime', () => {
  assert.equal(flightHHMM('2026-06-29T07:35:00+00:00'), '07:35');
  assert.equal(flightHHMM(''), '');
  assert.equal(flightHHMM(undefined), '');
});

test('bonus policy: month key, tier bonuses, rating gate, milestones', () => {
  assert.equal(bonusMonthKey(new Date('2026-07-04T12:00:00Z')), '2026-07');
  assert.equal(bonusMonthKey(new Date('2026-01-01T00:30:00Z')), '2026-01');
  assert.equal(monthlyBonusForBalance(1999), 0);
  assert.equal(monthlyBonusForBalance(2000), 200);
  assert.equal(monthlyBonusForBalance(5000), 500);
  assert.ok(qualifiesForRatingBonus({ rating: 4.9, ratingCount: 5 }));
  assert.ok(!qualifiesForRatingBonus({ rating: 4.8, ratingCount: 50 }));
  assert.ok(!qualifiesForRatingBonus({ rating: 5, ratingCount: 4 }));
  assert.ok(!qualifiesForRatingBonus(null));
  assert.equal(milestoneBonusAt(50), 25);
  assert.equal(milestoneBonusAt(100), 25);
  assert.equal(milestoneBonusAt(49), 0);
  assert.equal(milestoneBonusAt(0), 0);
});

test('Atlas Pro codes: mint, verify, reject tampering — and mirror the app engine', () => {
  // deterministic mint
  let n = 0;
  const seq = [0.1, 0.5, 0.9, 0.2, 0.7, 0.3, 0.8, 0.05];
  const rand = () => seq[n++ % seq.length];
  const code = makeProCode(rand);
  assert.match(code, /^ATLS-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{2}$/);
  assert.equal(validProCode(code), true);
  assert.equal(validProCode(code.toLowerCase()), true); // case-insensitive
  assert.equal(validProCode(code.replace(/-/g, ' ')), true); // punctuation-insensitive
  // tampering: flip one body character → checksum fails
  const flipped = code[5] === 'A' ? code.slice(0, 5) + 'B' + code.slice(6)
                                  : code.slice(0, 5) + 'A' + code.slice(6);
  assert.equal(validProCode(flipped), false);
  assert.equal(validProCode('ATLS-AAAA-AAAA-AA'), false);
  assert.equal(validProCode(''), false);
  assert.equal(validProCode(null), false);

  // parity with the app: the engine must accept every server-minted code,
  // and the server must accept every engine-minted code
  type Engine = { makeProCode: (r: () => number) => string; validProCode: (c: unknown) => boolean };
  const sandbox = { module: { exports: {} as Engine } };
  vm.createContext(sandbox);
  const enginePath = existsSync('../atlas/engine.js') ? '../atlas/engine.js' : 'atlas/engine.js';
  vm.runInContext(readFileSync(enginePath, 'utf8'), sandbox);
  const engine = sandbox.module.exports;
  for (let i = 0; i < 50; i++) {
    assert.equal(engine.validProCode(makeProCode()), true, 'engine must accept server codes');
    assert.equal(validProCode(engine.makeProCode(Math.random)), true, 'server must accept engine codes');
  }
});

test('Atlas Pro fulfilment email carries the code and the activation path', () => {
  const msg = atlasProEmail('ATLS-R6RH-K72D-7M');
  assert.match(msg.subject, /Atlas Pro/);
  assert.ok(msg.text.includes('ATLS-R6RH-K72D-7M'));
  assert.match(msg.text, /Settings/);
  assert.match(msg.text, /apexvip\.uk\/atlas/);
});

test('community clips: submission caps and unlisted YouTube metadata', () => {
  assert.equal(validateClipSubmission({ size: 5e6, contentType: 'video/webm', durS: 90 }).ok, true);
  assert.equal(validateClipSubmission({ size: 5e6, contentType: 'video/mp4', durS: 90 }).ok, true);
  assert.equal(validateClipSubmission({ size: 0, contentType: 'video/webm' }).ok, false);
  assert.equal(validateClipSubmission({ size: 300 * 1024 * 1024, contentType: 'video/webm' }).ok, false);
  assert.equal(validateClipSubmission({ size: 5e6, contentType: 'image/png' }).ok, false);
  assert.equal(validateClipSubmission({ size: 5e6, contentType: 'video/webm', durS: 3600 }).ok, false);

  const meta = ytClipMeta({ t: Date.UTC(2026, 7, 9, 14, 30), durS: 125 });
  assert.match(meta.snippet.title, /^Atlas dashcam — 2026-08-09 14:30 UTC$/);
  assert.ok(meta.snippet.description.includes('2:05'));
  assert.equal(meta.status.privacyStatus, 'unlisted'); // never public unseen
  assert.equal(meta.snippet.categoryId, '2');
});

test('guardianEmail: plain, complete, junk-safe', () => {
  const m = guardianEmail({ name: 'Rafa', lat: 51.5, lon: -0.12,
    watch: 'https://apexvip.uk/atlas/#watch=AB23CD', t: Date.UTC(2026, 7, 16, 12, 0) });
  assert.match(m.subject, /Rafa may need help/);
  assert.ok(m.text.includes('did not respond'));
  assert.ok(m.text.includes('51.50000, -0.12000'));
  assert.ok(m.text.includes('openstreetmap.org/?mlat=51.50000'));
  assert.ok(m.text.includes('#watch=AB23CD'));
  assert.ok(m.text.includes('emergency services'));
  // no name, no position (0,0 sentinel), no link — still a sane email
  const bare = guardianEmail({});
  assert.match(bare.subject, /An Atlas driver/);
  assert.ok(!bare.text.includes('undefined'));
  assert.ok(!guardianEmail({ lat: 0, lon: 0 }).text.includes('0.00000'));
});

// ── Stripe booking payments ──────────────────────────────────────────────────
const NOW = new Date('2026-12-12T10:00:00Z');

test('pickupAt parses date + time, defaults time to noon, rejects junk', () => {
  assert.equal(pickupAt('2026-12-20', '09:30')?.toISOString(), '2026-12-20T09:30:00.000Z');
  assert.equal(pickupAt('2026-12-20', '9:05')?.toISOString(), '2026-12-20T09:05:00.000Z');
  assert.equal(pickupAt('2026-12-20', '')?.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.equal(pickupAt('20/12/2026', '09:30'), null);
  assert.equal(pickupAt(undefined, '09:30'), null);
});

test('checkout mode: authorize within 5 days, save the card beyond', () => {
  assert.equal(stripeCheckoutMode('2026-12-13', '10:00', NOW), 'payment');
  assert.equal(stripeCheckoutMode('2026-12-17', '10:00', NOW), 'payment');  // exactly 5 days
  assert.equal(stripeCheckoutMode('2026-12-17', '10:01', NOW), 'setup');
  assert.equal(stripeCheckoutMode('2027-02-01', '10:00', NOW), 'setup');
  assert.equal(stripeCheckoutMode('', '', NOW), 'payment');                 // unknown date: authorize now
});

test('saved cards are authorized 48h before pickup', () => {
  assert.equal(dueForAuthorization('2026-12-14', '10:00', NOW), true);   // exactly 48h
  assert.equal(dueForAuthorization('2026-12-14', '10:01', NOW), false);
  assert.equal(dueForAuthorization('2026-12-12', '08:00', NOW), true);   // already past
  assert.equal(dueForAuthorization('nonsense', '', NOW), true);
});

test('expected card amount: own fare, convoy lead covers the party, less ledger coins', () => {
  assert.equal(expectedCashMinor({ price: 185 }), 18500);
  assert.equal(expectedCashMinor({ price: 185 }, 60), 12500);
  assert.equal(expectedCashMinor({ price: 99.99 }), 9999);
  assert.equal(expectedCashMinor({ price: 50 }, 80), 0);
  // The party total counts only on a convoy lead…
  assert.equal(expectedCashMinor({ price: 225, convoyTotal: 675, convoyId: 'APX-1', convoyVan: 1 }), 67500);
  assert.equal(expectedCashMinor({ price: 225, convoyTotal: 675 }), 22500);
  assert.equal(expectedCashMinor({ price: 225, convoyTotal: 675, convoyId: 'APX-1', convoyVan: 2 }), 22500);
  // …and can only raise the bar, never lower it below the van's own fare.
  assert.equal(expectedCashMinor({ price: 900, convoyTotal: 0, convoyId: 'APX-1', convoyVan: 1 }), 90000);
  assert.equal(expectedCashMinor({ price: 900, convoyTotal: 19, convoyId: 'APX-1', convoyVan: 1 }), 90000);
});

test('trusted pickup: the earlier of the checkout time and the current booking', () => {
  const fixed = Date.parse('2026-12-20T09:00:00Z');
  assert.equal(trustedPickupAt(fixed, '2027-01-20', '09:00')?.toISOString(), '2026-12-20T09:00:00.000Z');
  assert.equal(trustedPickupAt(fixed, '2026-12-15', '09:00')?.toISOString(), '2026-12-15T09:00:00.000Z');
  assert.equal(trustedPickupAt(fixed, '', '')?.toISOString(), '2026-12-20T09:00:00.000Z');
  assert.equal(trustedPickupAt(null, '2026-12-15', '09:00')?.toISOString(), '2026-12-15T09:00:00.000Z');
  assert.equal(trustedPickupAt(undefined, '', ''), null);
});

test('cancellation: free outside 24h, fee review inside, only the ops team skips the window', () => {
  const pickup = new Date('2026-12-13T10:00:00Z');
  assert.equal(cancellationOutcome(pickup, new Date('2026-12-12T10:00:00Z'), 'client'), 'release');
  assert.equal(cancellationOutcome(pickup, new Date('2026-12-12T10:00:01Z'), 'client'), 'fee_review');
  assert.equal(cancellationOutcome(pickup, new Date('2026-12-13T09:00:00Z'), 'ops'), 'release');
  // A cancellation that does not say who made it follows the window.
  assert.equal(cancellationOutcome(pickup, new Date('2026-12-13T09:00:00Z'), undefined), 'fee_review');
  assert.equal(cancellationOutcome(pickup, new Date('2026-12-13T09:00:00Z'), 'concierge'), 'fee_review');
  assert.equal(cancellationOutcome(null, new Date('2026-12-13T09:00:00Z'), 'client'), 'release');
  assert.equal(lateCancelFeeMinor(18500), 9250);
  assert.equal(lateCancelFeeMinor(18501), 9251);
});

test('configuredSecret: the `unset` placeholder and blanks read as not configured', () => {
  assert.equal(configuredSecret('unset'), '');
  assert.equal(configuredSecret(' UNSET \n'), '');
  assert.equal(configuredSecret(''), '');
  assert.equal(configuredSecret(undefined), '');
  assert.equal(configuredSecret('  rk_live_abc \n'), 'rk_live_abc');
  assert.equal(secretValue({ value: () => 'unset' }), '');
  assert.equal(secretValue({ value: () => 'sk_test_x' }), 'sk_test_x');
});

test('vouchers: codes normalise to upper case letters, digits and dashes', () => {
  assert.equal(normalizeVoucherCode(' vip-7k2q 9m '), 'VIP-7K2Q9M');
  assert.equal(normalizeVoucherCode('welcome£10!'), 'WELCOME10');
  assert.equal(normalizeVoucherCode(null), '');
  assert.equal(normalizeVoucherCode('A'.repeat(40)).length, 24);
  assert.equal(validVoucherCode('VIP-7K2Q9M'), true);
  assert.equal(validVoucherCode('AB'), false);
  assert.equal(validVoucherCode('-ABC'), false);
  assert.equal(londonToday(new Date('2026-06-30T23:30:00Z')), '2026-07-01'); // BST
  assert.equal(londonToday(new Date('2026-12-31T23:30:00Z')), '2026-12-31'); // GMT
});

test('vouchers: usable only while active, in date and with uses left', () => {
  const v = { kind: 'percent', value: 20, maxUses: 1, used: 0, expires: '2026-12-31', active: true };
  assert.equal(voucherProblem(v, '2026-12-31'), '');
  assert.equal(voucherProblem(v, '2027-01-01'), 'expired');
  assert.equal(voucherProblem({ ...v, used: 1 }, '2026-12-01'), 'used_up');
  assert.equal(voucherProblem({ ...v, maxUses: 0, used: 999 }, '2026-12-01'), ''); // no limit
  assert.equal(voucherProblem({ ...v, active: false }, '2026-12-01'), 'inactive');
  assert.equal(voucherProblem({ ...v, expires: '' }, '2030-01-01'), '');
  assert.equal(voucherProblem({ ...v, kind: 'free' }, '2026-12-01'), 'invalid');
  assert.equal(voucherProblem({ ...v, value: 0 }, '2026-12-01'), 'invalid');
  assert.equal(voucherProblem({ ...v, value: 150 }, '2026-12-01'), 'invalid');
  assert.equal(voucherProblem(null, '2026-12-01'), 'not_found');
  assert.equal(voucherMessage('used_up'), 'This voucher has already been used');
  assert.equal(voucherMessage('not_found'), "That code isn't valid");
});

test('vouchers: percentage rounds to the pound, fixed amounts never exceed the fare', () => {
  assert.equal(voucherDiscount({ kind: 'percent', value: 20 }, 185), 37);
  assert.equal(voucherDiscount({ kind: 'percent', value: 15 }, 225), 34);
  assert.equal(voucherDiscount({ kind: 'percent', value: 100 }, 225), 225);
  assert.equal(voucherDiscount({ kind: 'amount', value: 25 }, 225), 25);
  assert.equal(voucherDiscount({ kind: 'amount', value: 500 }, 225), 225);
  assert.equal(voucherDiscount({ kind: 'amount', value: 12.5 }, 90), 12.5);
  assert.equal(voucherDiscount({ kind: 'nope', value: 50 }, 225), 0);
  assert.equal(voucherLabel({ kind: 'percent', value: 20 }), '20% off');
  assert.equal(voucherLabel({ kind: 'amount', value: 25 }), '£25 off');
  assert.equal(voucherLabel({ kind: 'amount', value: 12.5 }), '£12.50 off');
});

test('vouchers: a booking may not take more off than its voucher allows', () => {
  const pct = { kind: 'percent', value: 20 };
  assert.equal(voucherFareProblem(pct, { base: 185, discount: 37, price: 148 }), '');
  assert.equal(voucherFareProblem(pct, { base: 185, discount: 37.5, price: 147.5 }), ''); // rounding slack
  assert.match(voucherFareProblem(pct, { base: 185, discount: 60, price: 125 }), /more than the voucher allows/);
  assert.match(voucherFareProblem(pct, { base: 185, discount: 37, price: 100 }), /below the fare/);
  const free = { kind: 'amount', value: 300 };
  assert.equal(voucherFareProblem(free, { base: 225, discount: 225, price: 0 }), '');
  // A convoy checks the whole party: per-van splits that sum to the discount pass.
  assert.equal(voucherFareProblem({ kind: 'amount', value: 50 }, { base: 600, discount: 49.98, price: 550.02 }), '');
});

test('driver payouts: pence, the auto-pay switch and Stripe account state', () => {
  assert.equal(toMinor(80), 8000);
  assert.equal(toMinor(148.07), 14807);
  assert.equal(toMinor(0.1 + 0.2), 30);
  assert.equal(toMinor('nope'), 0);
  assert.equal(toMinor(-5), 0);
  assert.equal(autoPayoutsOn(undefined), true);
  assert.equal(autoPayoutsOn({}), true);
  assert.equal(autoPayoutsOn({ autoDriverPayouts: true }), true);
  assert.equal(autoPayoutsOn({ autoDriverPayouts: false }), false);
  assert.deepEqual(connectAccountState({ details_submitted: false }),
    { status: 'onboarding', detailsSubmitted: false, payoutsEnabled: false, transfersActive: false });
  assert.deepEqual(connectAccountState({ details_submitted: true, payouts_enabled: false, capabilities: { transfers: 'active' } }),
    { status: 'restricted', detailsSubmitted: true, payoutsEnabled: false, transfersActive: true });
  assert.deepEqual(connectAccountState({ details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } }),
    { status: 'active', detailsSubmitted: true, payoutsEnabled: true, transfersActive: true });
  assert.equal(connectAccountState({ details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'pending' } }).transfersActive, false);
  assert.equal(connectAccountState(null).status, 'onboarding');
  assert.equal(liveAccountId({ accountId: 'acct_1AbC' }), 'acct_1AbC');
  assert.equal(liveAccountId({ accountId: 'acct_mock_driver1' }), '');
  assert.equal(liveAccountId({ accountId: 'acct_1AbC', mock: true }), '');
  assert.equal(liveAccountId(undefined), '');
});

test('driver payouts: each trip pays from its own charge, the rest from the balance', () => {
  const plan = planSettlement([
    { id: 'a', amountMinor: 8000, charge: 'ch_a', chargeLeftMinor: 10000 },
    { id: 'b', amountMinor: 8000, charge: null },                            // cash / Square
    { id: 'c', amountMinor: 9000, charge: 'ch_c', chargeLeftMinor: 5000 },  // share > what was charged
    // A convoy: three vans share the lead's charge; the third doesn't fit.
    { id: 'v1', amountMinor: 8000, charge: 'ch_lead', chargeLeftMinor: 20000 },
    { id: 'v2', amountMinor: 8000, charge: 'ch_lead' },
    { id: 'v3', amountMinor: 8000, charge: 'ch_lead' },
    { id: 'zero', amountMinor: 0, charge: 'ch_z', chargeLeftMinor: 5000 },
  ]);
  assert.deepEqual(plan.fromCharge.map((x) => x.id), ['a', 'v1', 'v2']);
  assert.deepEqual(plan.fromCharge[1], { id: 'v1', amountMinor: 8000, charge: 'ch_lead' });
  assert.deepEqual(plan.fromBalance, { ids: ['b', 'c', 'v3'], amountMinor: 25000 });
  assert.deepEqual(planSettlement([]), { fromCharge: [], fromBalance: { ids: [], amountMinor: 0 } });
});

test('cleanDriverInvite: tidies the Add Driver form and names the first problem', () => {
  const r = cleanDriverInvite({ name: '  Ana   Silva ', email: ' Ana.Silva@Example.CO.UK ', phone: '+44 (0)7700 900-123', vehicle: ' S-Class ', reg: ' lb19 xyz ' });
  assert.deepEqual(r, { ok: true, invite: { name: 'Ana Silva', email: 'ana.silva@example.co.uk', phone: '+4407700900123', vehicle: 'S-Class', reg: 'LB19 XYZ' } });
  assert.deepEqual(cleanDriverInvite({ name: 'Bo Li', email: 'bo@x.io' }), { ok: true, invite: { name: 'Bo Li', email: 'bo@x.io', phone: '', vehicle: '', reg: '' } });
  const problem = (o: unknown) => { const x = cleanDriverInvite(o); return x.ok ? '' : x.problem; };
  assert.match(problem({}), /full name/);
  assert.match(problem(null), /full name/);
  assert.match(problem({ name: 'A' }), /full name/);
  assert.match(problem({ name: 'x'.repeat(81), email: 'a@b.co' }), /too long/);
  assert.match(problem({ name: 'Ana Silva' }), /email address/);
  for (const email of ['ana', 'ana@', '@x.com', 'ana@x', 'a b@x.com', 'ana@x.c', 'ana@@x.com', 'ana@x..com']) {
    assert.match(problem({ name: 'Ana Silva', email }), /doesn't look right/, email);
  }
  assert.match(problem({ name: 'Ana Silva', email: 'a@b.co', phone: '12' }), /phone/);
  assert.match(problem({ name: 'Ana Silva', email: 'a@b.co', phone: 'call me' }), /phone/);
  assert.match(problem({ name: 'Ana Silva', email: 'a@b.co', vehicle: 'v'.repeat(41) }), /vehicle/);
  assert.match(problem({ name: 'Ana Silva', email: 'a@b.co', reg: 'LB19-XYZ!' }), /number plate/);
  assert.equal(problem({ name: 'Ana Silva', email: 'a@b.co', name2: 1, role: 'admin' }), '');
  // Non-strings are ignored, never coerced into the record.
  assert.match(problem({ name: ['Ana', 'Silva'], email: 'a@b.co' }), /full name/);
});

test('jobAlertRecipients: drivers in the market who could take it, online or not', () => {
  const ok = { compliance: { compliant: true } };
  const drivers = [
    { id: 'a', status: 'online', market: 'london' },
    { id: 'b', status: 'online' }, // no market: London's
    { id: 'c', status: 'offline', market: 'london', ...ok },
    { id: 'c2', market: 'london', ...ok }, // never set a status: offline
    { id: 'd', status: 'ontrip', market: 'london', ...ok },
    { id: 'e', status: 'online', market: 'dubai' },
    { id: 'f', status: 'online', market: 'london', compliance: { compliant: false } },
    { id: 'g', status: 'online', market: 'london', ...ok },
    { id: 'h', status: 'offline', market: 'london' }, // not approved yet
    { id: 'i', status: 'offline', market: 'london', compliance: { compliant: false } }, // expired document
    { id: 'j', status: 'offline', market: 'london', compliance: null },
    { id: 'k', status: 'offline', market: 'dubai', ...ok },
    { id: 'a', status: 'online', market: 'london' }, // duplicate
    { id: '', status: 'online' },
  ];
  assert.deepEqual(jobAlertRecipients(drivers, 'london'), ['a', 'b', 'c', 'c2', 'g']);
  assert.deepEqual(jobAlertRecipients(drivers, undefined), ['a', 'b', 'c', 'c2', 'g']); // a job with no market is London's
  assert.deepEqual(jobAlertRecipients(drivers, 'dubai'), ['e', 'k']);
  assert.deepEqual(jobAlertRecipients(drivers, 'paris'), []);
  assert.deepEqual(jobAlertRecipients([], 'london'), []);
});

test('jobAlertRecipients: quiet hours leave offline drivers alone, not online ones', () => {
  const ok = { compliance: { compliant: true } };
  const drivers = [
    { id: 'on', status: 'online', market: 'london' },
    { id: 'off', status: 'offline', market: 'london', ...ok },
    { id: 'never', market: 'london', ...ok },
  ];
  assert.deepEqual(jobAlertRecipients(drivers, 'london', { quiet: true }), ['on']);
  assert.deepEqual(jobAlertRecipients(drivers, 'london', { quiet: false }), ['on', 'off', 'never']);
  assert.deepEqual(jobAlertRecipients(drivers, 'london'), ['on', 'off', 'never']);
});

test('quiet hours: overnight by default, in the market\'s own time', () => {
  assert.deepEqual(DEFAULT_QUIET_HOURS, { start: '22:00', end: '07:00' });
  const at = (hhmm: string) => hhmmMinutes(hhmm) as number;
  // Default 22:00–07:00, across midnight: from 22:00 up to (not including) 07:00.
  for (const t of ['22:00', '23:59', '00:00', '03:30', '06:59']) assert.equal(inQuietHours(at(t), undefined), true, t);
  for (const t of ['07:00', '12:00', '21:59']) assert.equal(inQuietHours(at(t), undefined), false, t);
  // Saved hours, within one day and across midnight.
  assert.equal(inQuietHours(at('13:00'), { start: '12:00', end: '14:00' }), true);
  assert.equal(inQuietHours(at('14:00'), { start: '12:00', end: '14:00' }), false);
  assert.equal(inQuietHours(at('05:00'), { start: '23:30', end: '6:15' }), true);
  // The same start and end: no quiet hours. Junk: the default.
  assert.equal(inQuietHours(at('03:00'), { start: '00:00', end: '00:00' }), false);
  assert.equal(inQuietHours(at('03:00'), { start: '25:00', end: '07:00' }), true);
  assert.deepEqual(quietHoursSetting({ start: '9:05', end: '17:30' }), { start: '09:05', end: '17:30' });
  assert.deepEqual(quietHoursSetting({ start: '22:00' }), DEFAULT_QUIET_HOURS);
  assert.deepEqual(quietHoursSetting('22:00-07:00'), DEFAULT_QUIET_HOURS);
  assert.equal(hhmmMinutes('24:00'), null);
  assert.equal(hhmmMinutes('7:60'), null);
  assert.equal(hhmmMinutes(null), null);
  // London's clock: GMT in winter, BST in summer. Dubai is UTC+4 all year.
  assert.equal(localMinutes(new Date('2026-12-14T22:30:00Z'), 'Europe/London'), at('22:30'));
  assert.equal(localMinutes(new Date('2026-07-01T21:30:00Z'), 'Europe/London'), at('22:30'));
  assert.equal(localMinutes(new Date('2026-07-01T00:15:00Z'), 'Asia/Dubai'), at('04:15'));
  assert.equal(localMinutes(new Date('2026-12-14T00:05:00Z'), 'Europe/London'), at('00:05'));
  assert.equal(marketTimeZone('london'), 'Europe/London');
  assert.equal(marketTimeZone(undefined), 'Europe/London');
  assert.equal(marketTimeZone('dubai'), 'Asia/Dubai');
  assert.equal(marketTimeZone('atlantis'), 'Europe/London');
});

test('jobAlertMessage: pay, route and time, short enough for a lock screen', () => {
  const job = {
    pay: 96, serviceLabel: 'Airport Transfer', date: '2026-12-15', time: '09:30',
    pickup: 'Heathrow Terminal 5, Hounslow TW6 2GA, UK', dropoff: 'The Connaught, Carlos Place, Mayfair, London',
  };
  assert.deepEqual(jobAlertMessage(job, 'open'), {
    title: 'New job · £96',
    body: 'Airport Transfer · Heathrow Terminal 5 → The Connaught · 15 Dec, 09:30',
  });
  assert.deepEqual(jobAlertMessage(job, 'assigned'), {
    title: 'Job assigned to you · £96',
    body: 'Airport Transfer · Heathrow Terminal 5 → The Connaught · 15 Dec, 09:30. Open the app to accept it.',
  });
  assert.deepEqual(jobAlertMessage({ pickup: 'Soho', time: 'Now' }, 'open'), { title: 'New job', body: 'Soho · Now' });
  assert.equal(jobAlertMessage({ pay: 685, currency: 'AED' }, 'open').title, 'New job · AED 685');
  assert.equal(moneyLabel(95.6), '£96');
  assert.equal(moneyLabel(0), '');
  assert.equal(moneyLabel('junk'), '');
  assert.equal(moneyLabel(120, 'usd'), '$120');
  assert.equal(shortPlace('  A   very long street name that keeps going and going, London'), 'A very long street name that keeps goin…');
  assert.equal(shortPlace(undefined), '');
  assert.equal(jobWhen('2026-01-05', ''), '5 Jan');
  assert.equal(jobWhen('', '14:00'), '14:00');
  assert.equal(jobWhen('2026-13-01', 'Now'), 'Now');
  assert.equal(jobWhen(undefined, undefined), 'Now');
});

// ── Repeat journeys ──────────────────────────────────────────────────────────
test('nextRepeatDate: weekly, weekdays (skips the weekend) and monthly (keeps the day)', () => {
  assert.equal(nextRepeatDate('weekly', '2026-12-21'), '2026-12-28');
  assert.equal(nextRepeatDate('weekly', '2026-12-28'), '2027-01-04'); // across the year
  assert.equal(nextRepeatDate('weekdays', '2026-12-21'), '2026-12-22'); // Mon → Tue
  assert.equal(nextRepeatDate('weekdays', '2026-12-25'), '2026-12-28'); // Fri → Mon
  assert.equal(nextRepeatDate('weekdays', '2026-12-26'), '2026-12-28'); // Sat → Mon
  assert.equal(nextRepeatDate('monthly', '2026-12-21'), '2027-01-21');
  assert.equal(nextRepeatDate('monthly', '2027-01-31'), '2027-02-28'); // short month
  assert.equal(nextRepeatDate('monthly', '2027-02-28', 31), '2027-03-31'); // back to the 31st
  assert.equal(nextRepeatDate('monthly', '2028-01-31', 31), '2028-02-29'); // leap year
  assert.equal(nextRepeatDate('weekly', 'next tuesday'), null);
  assert.equal(nextRepeatDate('weekly', '2026-02-30'), null);
});

test('isRepeatFreq accepts only the three schedules', () => {
  assert.ok(isRepeatFreq('weekly') && isRepeatFreq('weekdays') && isRepeatFreq('monthly'));
  assert.ok(!isRepeatFreq('Every week') && !isRepeatFreq('daily') && !isRepeatFreq(undefined));
});

test('upcomingRepeatDate skips dates already gone by, never books the past', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  assert.equal(upcomingRepeatDate('weekly', '2026-12-14', '07:30', now), '2026-12-21');
  // Last booked a month ago: the missed weeks are skipped.
  assert.equal(upcomingRepeatDate('weekly', '2026-11-16', '07:30', now), '2026-12-21');
  // Same day, pickup still ahead.
  assert.equal(upcomingRepeatDate('weekdays', '2026-12-18', '18:00', new Date('2026-12-21T09:00:00Z')), '2026-12-21');
  assert.equal(upcomingRepeatDate('weekdays', '2026-12-18', '08:00', new Date('2026-12-21T09:00:00Z')), '2026-12-22');
  assert.equal(upcomingRepeatDate('weekly', 'junk', '08:00', now), null);
});

test('repeatDue: booked within REPEAT_BOOK_AHEAD_HOURS of pickup', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  assert.equal(REPEAT_BOOK_AHEAD_HOURS, 72);
  assert.equal(repeatDue('2026-12-23', '12:00', now), true); // exactly 72h
  assert.equal(repeatDue('2026-12-23', '12:01', now), false);
  assert.equal(repeatDue('2026-12-21', '07:30', now), true);
  assert.equal(repeatDue('bad', '07:30', now), false);
});

test('repeatRef: the first journey\'s reference plus the date', () => {
  assert.equal(repeatRef('APX-4821', '2027-01-04'), 'APX-4821-270104');
  assert.equal(repeatRef('', '2027-01-04'), 'APX-270104');
});

test('repeatSourceProblem: only a verified card booking of the same client repeats', () => {
  const ok = { clientId: 'c1', status: 'confirmed', paymentProvider: 'stripe', paymentVerified: true,
    paymentStatus: 'authorized', stripeCustomerId: 'cus_1', stripePaymentMethodId: 'pm_1',
    date: '2026-12-21', time: '07:30' };
  assert.equal(repeatSourceProblem(ok, 'c1'), '');
  assert.equal(repeatSourceProblem({ ...ok, status: 'completed', paymentStatus: 'captured' }, 'c1'), '');
  assert.match(repeatSourceProblem(null, 'c1'), /not found/);
  assert.match(repeatSourceProblem(ok, 'c2'), /another account/);
  assert.match(repeatSourceProblem({ ...ok, status: 'cancelled' }, 'c1'), /cancelled/);
  assert.match(repeatSourceProblem({ ...ok, convoyId: 'APX-1' }, 'c1'), /more than one vehicle/);
  assert.match(repeatSourceProblem({ ...ok, fareFlagged: true }, 'c1'), /reviewed/);
  assert.equal(repeatSourceProblem({ ...ok, paymentStatus: 'unverified', paymentVerified: false }, 'c1'), 'wait');
  assert.match(repeatSourceProblem({ ...ok, paymentProvider: null, paymentVerified: undefined }, 'c1'), /paid by card/);
  assert.match(repeatSourceProblem({ ...ok, paymentVerified: false }, 'c1'), /paid by card/);
  assert.match(repeatSourceProblem({ ...ok, stripePaymentMethodId: null }, 'c1'), /saved card/);
  assert.match(repeatSourceProblem({ ...ok, time: 'Now' }, 'c1'), /fixed date and time/);
  assert.match(repeatSourceProblem({ ...ok, date: '' }, 'c1'), /fixed date and time/);
});

test('repeatWhen reads like the app: weekday, day, month and time', () => {
  assert.equal(repeatWhen('2026-12-28', '07:30'), 'Mon 28 Dec at 07:30');
  assert.equal(repeatWhen('2026-12-28', ''), 'Mon 28 Dec');
});

test('repeatBookingPayload: same trip, new date, full fare, nothing carried that is per-booking', () => {
  const src = {
    ref: 'APX-4821', clientId: 'c1', clientName: 'James', clientEmail: 'j@example.com', clientPhone: '+447700900000',
    serviceType: 'airport', serviceLabel: 'Airport Transfer', pickup: 'Kensington', dropoff: '', airport: 'Heathrow T5',
    flight: 'BA117', date: '2026-12-21', time: '07:30', vehicle: 'Mercedes S-Class', vehicleId: 'sClass',
    price: 185, baseFare: 185, discount: 0, vat: 31, apexRedeemed: 20, promoApplied: false,
    status: 'completed', paymentProvider: 'stripe', paymentStatus: 'captured', paymentVerified: true,
    stripePaymentIntentId: 'pi_1', stripeCustomerId: 'cus_1', stripePaymentMethodId: 'pm_1',
    driverId: 'd1', driverName: 'Sam', driverPlate: 'AB12 CDE', myRating: 5, location: 'london',
    concierge: null, paMode: false, paPassenger: null, congestionCharge: 0,
  };
  const p = repeatBookingPayload(src, '2026-12-28', 'APX-4821-261228', 'sched1');
  assert.equal(p.date, '2026-12-28');
  assert.equal(p.time, '07:30');
  assert.equal(p.ref, 'APX-4821-261228');
  assert.equal(p.airport, 'Heathrow T5');
  assert.equal(p.price, 185);
  assert.equal(p.vat, 31);
  assert.equal(p.apexRedeemed, 0);
  assert.equal(p.status, 'confirmed');
  assert.equal(p.repeatOf, 'sched1');
  assert.equal(p.repeatSourceRef, 'APX-4821');
  for (const k of ['driverId', 'myRating', 'stripeCustomerId', 'stripePaymentMethodId', 'paymentVerified', 'voucherCode']) {
    assert.ok(!(k in p), `${k} must not be copied`);
  }
  assert.equal(p.stripePaymentIntentId, null);
  assert.equal(p.driverName, '');
  // A voucher was for the first journey only: repeats pay the fare before it.
  const v = repeatBookingPayload({ ...src, voucherCode: 'WELCOME20', price: 148, baseFare: 185, discount: 37 }, '2026-12-28', 'r', 's');
  assert.equal(v.price, 185);
  assert.equal(v.discount, 0);
  // Without a voucher the checked price is used, whatever baseFare says.
  const w = repeatBookingPayload({ ...src, price: 185, baseFare: 1 }, '2026-12-28', 'r', 's');
  assert.equal(w.price, 185);
});

test('cleanCabinPrefs: only the client\'s own allowed choices reach the brief', () => {
  assert.deepEqual(cleanCabinPrefs({ temperature: 'warm', music: 'rave', convo: 'silent', newspaper: null, discrete: true, x: 1 }),
    { temperature: 'warm', convo: 'silent', discrete: true });
  for (const v of [null, undefined, 'cool', [], {}, { music: '' }, { discrete: 'true' }]) assert.equal(cleanCabinPrefs(v), null);
});

test('repeatBookingPayload carries the cabin preferences of the first journey', () => {
  const src = { clientId: 'c1', pickup: 'A', price: 100, cabinPrefs: { music: 'jazz' } };
  assert.deepEqual(repeatBookingPayload(src, '2026-12-28', 'APX-ABCDEF-261228', 's1').cabinPrefs, { music: 'jazz' });
});

test('giftAmount: whole pounds from £25 to £1,000 only', () => {
  assert.equal(giftAmount(150), 150);
  assert.equal(giftAmount('185'), 185);
  for (const v of [24, 1001, 75.5, -100, 'abc', null, undefined, NaN, Infinity]) assert.equal(giftAmount(v), 0);
});

test('giftCode: GIFT-XXXX-XXXX from the unambiguous alphabet', () => {
  const c = giftCode([0, 1, 2, 3, 28, 29, 30, 31]);
  assert.equal(c, 'GIFT-ABCD-6789');
  assert.match(giftCode([255, 128, 64, 32, 16, 8, 4, 2]), /^GIFT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.throws(() => giftCode([1, 2, 3]));
});

test('giftExpiry: same date two years on; 29 Feb falls back to 28 Feb', () => {
  assert.equal(giftExpiry('2026-12-20'), '2028-12-20');
  assert.equal(giftExpiry('2028-02-29'), '2030-02-28');
  assert.equal(giftExpiry('2028-02-29', 4), '2032-02-29');
});

test('giftIntentProblem: only a finished payment by this buyer for this amount issues a gift', () => {
  const gift = { buyerId: 'u1', amount: 150 };
  const pi = { status: 'succeeded', amount: 15000, amount_received: 15000, currency: 'gbp', metadata: { kind: GIFT_METADATA_KIND, uid: 'u1', amountMinor: '15000' } };
  assert.equal(giftIntentProblem(pi, gift), '');
  assert.equal(giftIntentProblem({ ...pi, status: 'processing' }, gift), 'pending');
  assert.equal(giftIntentProblem({ ...pi, status: 'requires_payment_method' }, gift), 'pending');
  assert.equal(giftIntentProblem({ ...pi, status: 'canceled' }, gift), 'failed');
  assert.equal(giftIntentProblem({ ...pi, metadata: { ...pi.metadata, uid: 'u2' } }, gift), 'mismatch');
  assert.equal(giftIntentProblem({ ...pi, metadata: { ...pi.metadata, kind: 'apexvip_booking' } }, gift), 'mismatch');
  assert.equal(giftIntentProblem({ ...pi, amount: 100 }, gift), 'mismatch');
  assert.equal(giftIntentProblem({ ...pi, amount_received: 100 }, gift), 'mismatch');
  assert.equal(giftIntentProblem({ ...pi, currency: 'usd' }, gift), 'mismatch');
  assert.equal(giftIntentProblem(pi, { buyerId: 'u1', amount: 75 }), 'mismatch');
});

// ── Business statements (statement.ts) ─────────────────────────────────────
import { buildStatement, statementCsv, statementMonths, statementText, cleanCostCode, monthLabel, dayLabel } from './statement.ts';

const SB = [
  { ref: 'APX-AAAAAA', date: '2026-12-03', time: '09:00', pickup: 'Mayfair', airport: 'Heathrow T5', serviceLabel: 'Airport Transfer', status: 'completed', price: 185, vat: 31, costCode: 'MKTG-26' },
  { ref: 'APX-BBBBBB', date: '2026-12-01', time: '18:30', pickup: 'Soho', dropoff: 'Canary Wharf', serviceLabel: 'Point to Point', status: 'completed', price: 64.5, costCode: '' },
  { ref: 'APX-CCCCCC', date: '2026-12-10', time: '07:00', pickup: 'Chelsea', dropoff: 'Gatwick', status: 'cancelled', paymentStatus: 'cancel_fee_captured', stripeCapturedMinor: 9750, costCode: 'MKTG-26' },
  { ref: 'APX-DDDDDD', date: '2026-12-12', status: 'cancelled', paymentStatus: 'released', price: 200 },
  { ref: 'APX-EEEEEE', date: '2026-12-20', status: 'confirmed', price: 300 },
  { ref: 'APX-FFFFFF', date: '2026-11-28', status: 'completed', price: 120, vat: 20 },
  { ref: 'APX-GGGGGG', date: 'soon', status: 'completed', price: 99 },
];

test('buildStatement: completed journeys and captured late-cancel fees, in date order', () => {
  const s = buildStatement(SB, '2026-12');
  assert.deepEqual(s.lines.map((l) => l.ref), ['APX-BBBBBB', 'APX-AAAAAA', 'APX-CCCCCC']);
  assert.equal(s.count, 3);
  assert.equal(s.total, 347);
  assert.equal(s.lines[0].vat, 10.75); // no stored VAT: a sixth of a VAT-inclusive fare
  assert.equal(s.lines[1].vat, 31);    // stored VAT kept
  assert.equal(s.lines[2].kind, 'cancellation');
  assert.equal(s.lines[2].amount, 97.5);
  assert.equal(s.vat, 58);
  assert.equal(s.net, 289);
  assert.equal(s.lines[1].journey, 'Mayfair to Heathrow T5');
  assert.deepEqual(s.byCostCode, [{ code: 'MKTG-26', count: 2, total: 282.5 }, { code: '', count: 1, total: 64.5 }]);
});

test('statementMonths: only months with something billed, newest first', () => {
  assert.deepEqual(statementMonths(SB), ['2026-12', '2026-11']);
  assert.deepEqual(statementMonths([]), []);
  assert.equal(buildStatement(SB, '2026-10').count, 0);
});

test('statementCsv: quoted where needed, formulas neutralised, totals row', () => {
  const csv = statementCsv(buildStatement([
    { ref: 'APX-1', date: '2026-12-01', time: '09:00', pickup: 'Claridge\'s, Brook St', dropoff: 'The "Shard"', status: 'completed', price: 100, vat: 16.67, costCode: '=HYPERLINK("x")' },
  ], '2026-12'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Date,Time,Reference,Journey,Service,Cost code,Amount (GBP),of which VAT (GBP)');
  assert.equal(lines[1], '2026-12-01,09:00,APX-1,"Claridge\'s, Brook St to The ""Shard""",Journey,"\'=HYPERLINK(""x"")",100.00,16.67');
  assert.equal(lines[2], 'Total,,,,,,100.00,16.67');
});

test('cleanCostCode and monthLabel', () => {
  assert.equal(cleanCostCode('  PROJ\n 42 <b> '), 'PROJ 42 b');
  assert.equal(cleanCostCode('x'.repeat(60)).length, 40);
  assert.equal(cleanCostCode(null), '');
  assert.equal(monthLabel('2026-12'), 'December 2026');
  assert.equal(monthLabel('nope'), 'nope');
});

test('statementText: the month in plain words, totals, cost codes, and what it is not', () => {
  const t = statementText(buildStatement(SB, '2026-12'));
  assert.match(t, /^ApexVIP statement for December 2026\n/);
  assert.match(t, /1 Dec 2026 18:30  APX-BBBBBB  £64\.50\nSoho to Canary Wharf\nPoint to Point\n/);
  assert.match(t, /Late cancellation fee, cost code MKTG-26/);
  assert.match(t, /Journeys and fees: 3\nTotal charged: £347\.00\nof which VAT: £58\.00\nBefore VAT: £289\.00/);
  assert.match(t, /By cost code\nMKTG-26: £282\.50 \(2\)\nNo cost code: £64\.50 \(1\)/);
  assert.match(t, /It is not a VAT invoice\. For one, email concierge@apexvip\.com with the references\./);
  // No cost codes anywhere: no breakdown.
  assert.doesNotMatch(statementText(buildStatement(SB, '2026-11')), /By cost code/);
});

test('statementText: a single receipt names its reference and skips the month summary', () => {
  const t = statementText(buildStatement([SB[0]], '2026-12'), 'receipt');
  assert.match(t, /^ApexVIP receipt APX-AAAAAA\n/);
  assert.doesNotMatch(t, /Journeys and fees|By cost code/);
  assert.match(t, /Total charged: £185\.00\nof which VAT: £31\.00\nBefore VAT: £154\.00/);
  assert.match(t, /This receipt lists what was charged to your card\. It is not a VAT invoice\. For one, email concierge@apexvip\.com with the reference\./);
  assert.equal(dayLabel('2026-12-03'), '3 Dec 2026');
  assert.equal(dayLabel('2026-13-03'), '2026-13-03');
});
