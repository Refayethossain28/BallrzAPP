/**
 * Emulator integration test: repeat journeys, booked for real against a fake Stripe.
 *
 * Runs the real bookRepeatJourneys (compiled lib/index.js, called directly)
 * with the Functions emulator running the booking triggers, and a small fake
 * of the Stripe API on 127.0.0.1:12111 (STRIPE_TEST_API, honoured only in the
 * emulator):
 *   1. A weekly repeat that is due is booked once: the card is held for the
 *      first journey's fare, the booking carries the hold, the booking trigger
 *      verifies it and offers it to drivers, and the schedule moves on.
 *   2. Running again books nothing twice.
 *   3. A repeat further than 72 hours away is only noted as the next date.
 *   4. A declined card skips that date; a second decline stops the series.
 *   5. A first journey not paid by card, cancelled, or another client's stops
 *      the series; one still being checked waits; an old-style schedule with
 *      no first journey is left alone.
 *   6. A voucher is not repeated: the card is held for the fare before it.
 *   7. A schedule can't start before its first journey.
 *
 * Run:  npm run test:emulator:repeat   (from functions/)
 */
import { createRequire } from 'module';
import http from 'node:http';
const require = createRequire(import.meta.url);
process.env.GCLOUD_PROJECT ||= 'demo-apexvip';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.STRIPE_TEST_API ||= 'http://127.0.0.1:12111';
// Lets this process's copy of the functions use the fake Stripe too.
process.env.FUNCTIONS_EMULATOR = 'true';
const admin = require('firebase-admin');
const fns = require('../lib/index.js');
const db = admin.firestore();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const ok = (n, c, x) => { if (c) console.log('ok  –', n); else { failures++; console.log('FAIL–', n, x !== undefined ? JSON.stringify(x) : ''); } };
async function waitFor(fn, tries = 80) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return null;
}

// ── Fake Stripe: off-session holds on a saved card ─────────────────────────
const fake = { intents: new Map(), idem: new Map(), cancelled: [], seq: 0 };
const nextId = (p) => `${p}_${(++fake.seq).toString().padStart(6, '0')}`;
function parseForm(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) {
    const parts = k.replace(/\]/g, '').split('[');
    let o = out;
    parts.forEach((p, i) => { if (i === parts.length - 1) o[p] = v; else o = (o[p] ||= {}); });
  }
  return out;
}
const err = (status, message, extra = {}) => [status, { error: { type: status === 402 ? 'card_error' : 'invalid_request_error', message, ...extra } }];
function route(method, path, body) {
  let m;
  if (method === 'POST' && path === '/v1/payment_intents') {
    if (body.payment_method === 'pm_decline') return err(402, 'Your card was declined.', { code: 'card_declined' });
    const pi = {
      id: nextId('pi'), object: 'payment_intent', status: body.capture_method === 'manual' ? 'requires_capture' : 'succeeded',
      amount: Number(body.amount), amount_received: 0, currency: body.currency, capture_method: body.capture_method,
      customer: body.customer, payment_method: body.payment_method, off_session: body.off_session, metadata: body.metadata || {},
    };
    fake.intents.set(pi.id, pi);
    return [200, pi];
  }
  if (method === 'GET' && path === '/v1/payment_intents/pi_unreachable') return [503, { error: { type: 'api_error', message: 'Stripe is down' } }];
  if (method === 'GET' && (m = path.match(/^\/v1\/payment_intents\/([^/]+)$/))) {
    const pi = fake.intents.get(m[1]);
    return pi ? [200, pi] : err(404, 'No such payment_intent');
  }
  if (method === 'POST' && (m = path.match(/^\/v1\/payment_intents\/([^/]+)\/cancel$/))) {
    const pi = fake.intents.get(m[1]);
    if (!pi) return err(404, 'No such payment_intent');
    pi.status = 'canceled';
    fake.cancelled.push(pi.id);
    return [200, pi];
  }
  return err(404, `Unrecognized request URL (${method}: ${path})`);
}
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const key = req.headers['idempotency-key'];
    let out = key && fake.idem.get(key);
    if (!out) {
      out = route(req.method, url.pathname, parseForm(raw));
      if (key && req.method === 'POST') fake.idem.set(key, out);
    }
    res.writeHead(out[0], { 'Content-Type': 'application/json', 'Request-Id': 'req_fake' });
    res.end(JSON.stringify(out[1]));
  });
});
await new Promise((r) => server.listen(Number(new URL(process.env.STRIPE_TEST_API).port), '127.0.0.1', r));

// ── Fixtures ────────────────────────────────────────────────────────────────
const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const TIME = '10:00';
/** A card hold the way checkout makes one. */
function hold(clientId, ref, date, amount, paymentMethod = 'pm_ok') {
  const pi = {
    id: nextId('pi'), object: 'payment_intent', status: 'requires_capture', amount, amount_received: 0,
    currency: 'gbp', capture_method: 'manual', customer: `cus_${clientId}`, payment_method: paymentMethod,
    metadata: { kind: 'apexvip_booking', uid: clientId, bookingRef: ref, date, time: TIME },
  };
  fake.intents.set(pi.id, pi);
  return pi.id;
}
// A first journey paid by card, written the way the app writes one; the
// booking trigger then checks its hold like any other.
function first(id, { clientId = 'c1', date = day(-5), pm = 'pm_ok', intent } = {}) {
  const ref = `APX-${id}`;
  return {
    ref, clientId, clientName: 'Repeat Client', clientEmail: '',
    serviceType: 'airport', serviceLabel: 'Airport Transfer', pickup: 'Kensington, London W8',
    dropoff: '', airport: 'Heathrow T5', flight: '', date, time: TIME,
    vehicle: 'Mercedes S-Class', vehicleId: 'sClass', location: 'london',
    price: 185, baseFare: 185, discount: 0, vat: 31, apexRedeemed: 0, promoApplied: false,
    status: 'confirmed', paymentProvider: 'stripe', paymentStatus: 'authorized',
    stripePaymentIntentId: intent || hold(clientId, ref, date, 18500, pm), stripeSetupIntentId: null,
    driverName: '', driverRating: null, driverPlate: '',
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
}
const settled = (id, want = (d) => d.paymentVerified === true) => waitFor(async () => {
  const d = (await db.doc(`bookings/${id}`).get()).data();
  return d && want(d) ? d : null;
});
const firsts = {
  weekly: first('weekly'),                              // next repeat in 2 days: due
  later: first('later', { date: day(-1) }),             // next in 6 days
  decline: first('decline', { pm: 'pm_decline' }),
  decline2: first('decline2', { pm: 'pm_decline' }),
  cancelled: first('cancelled'),
  theirs: first('theirs', { clientId: 'c2' }),
  voucher: first('voucher'),
  early: first('early', { date: day(30) }),
};
for (const [id, b] of Object.entries(firsts)) await db.doc(`bookings/${id}`).set(b);
for (const id of Object.keys(firsts)) ok(`first journey ${id} is verified by the booking trigger`, !!(await settled(id)));
// Paid in full with ApexCoin: no card.
await db.doc('bookings/coins').set({ ...first('coins', { intent: 'none' }), stripePaymentIntentId: null, paymentProvider: null, paymentStatus: 'pending', status: 'completed' });
// Stripe could not be reached when it was booked: still being checked.
await db.doc('bookings/checking').set(first('checking', { intent: 'pi_unreachable' }));
ok('a first journey Stripe could not check reads unverified', !!(await settled('checking', (d) => d.paymentStatus === 'unverified')));
// Changed after booking, the way the app and the team change them.
await db.doc('bookings/cancelled').update({ status: 'cancelled', cancelledBy: 'client' });
await db.doc('bookings/voucher').update({ voucherCode: 'WELCOME20', price: 148, discount: 37 });

const schedule = (id, extra = {}) => ({ clientId: 'c1', sourceBookingId: id, freq: 'weekly', active: true, ...extra });
for (const id of ['weekly', 'later', 'decline', 'cancelled', 'theirs', 'voucher', 'coins', 'checking']) {
  await db.doc(`recurring_bookings/${id}`).set(schedule(id));
}
await db.doc('recurring_bookings/decline2').set(schedule('decline2', { failures: 1 }));
await db.doc('recurring_bookings/early').set(schedule('early', { lastDate: '2020-01-06' }));
await db.doc('recurring_bookings/legacy').set({ clientId: 'c1', serviceType: 'airport', pickup: 'Mayfair', pattern: { dayOfWeek: 'Monday', time: '08:00' }, active: true });
const run = () => fns.bookRepeatJourneys.run({ scheduleTime: new Date().toISOString() });
const sched = async (id) => (await db.doc(`recurring_bookings/${id}`).get()).data();
const repeatDoc = (id, date) => db.doc(`bookings/repeat_${id}_${date}`);

ok('bookRepeatJourneys is exported and runnable', typeof fns.bookRepeatJourneys?.run === 'function');
await run();

// 1. Booked once, held, verified and dispatched.
const due = day(2);
const rep = await repeatDoc('weekly', due).get();
ok('a due weekly repeat is booked', rep.exists);
const r = rep.data() || {};
ok('it is the same trip on the new date', r.date === due && r.time === TIME && r.airport === 'Heathrow T5' && r.pickup === 'Kensington, London W8', r);
ok('it carries no driver or first-journey payment', !r.driverId && r.driverName === '' && r.stripePaymentIntentId !== firsts.weekly.stripePaymentIntentId && !r.paymentVerified);
ok('it names its schedule and reference', r.repeatOf === 'weekly' && r.ref === `APX-weekly-${due.slice(2).replace(/-/g, '')}`, r.ref);
const pi = fake.intents.get(r.stripePaymentIntentId);
ok('the saved card is held for the fare, off-session', pi && pi.amount === 18500 && pi.capture_method === 'manual' && pi.status === 'requires_capture' && pi.payment_method === 'pm_ok' && pi.customer === 'cus_c1' && pi.off_session === 'true', pi);
ok('the hold names this booking, client and pickup time', pi && pi.metadata.kind === 'apexvip_booking' && pi.metadata.uid === 'c1' && pi.metadata.bookingRef === r.ref && pi.metadata.date === due && pi.metadata.time === TIME, pi && pi.metadata);
const verified = await waitFor(async () => {
  const d = (await repeatDoc('weekly', due).get()).data() || {};
  return d.paymentVerified === true ? d : null;
});
ok('the booking trigger verifies the hold', verified && verified.paymentStatus === 'authorized' && verified.stripePaymentMethodId === 'pm_ok' && !verified.fareFlagged, verified);
const job = await waitFor(async () => {
  const j = await db.doc(`open_jobs/repeat_weekly_${due}`).get();
  return j.exists ? j.data() : null;
});
ok('and offers it to drivers', job && job.status === 'open' && job.date === due, job);
const s1 = await sched('weekly');
ok('the schedule moves on a week', s1.lastDate === due && s1.nextDate === day(9) && s1.failures === 0 && s1.active === true, s1);

// 2. No double booking.
const holds = fake.intents.size;
await run();
ok('running again books nothing twice', fake.intents.size === holds && !(await repeatDoc('weekly', day(9)).get()).exists);

// 3. Not yet due.
const s3 = await sched('later');
ok('a repeat more than 72 hours away is only noted', s3.nextDate === day(6) && !s3.lastDate && !(await repeatDoc('later', day(6)).get()).exists, s3);

// 4. Declines.
const s4 = await sched('decline');
ok('a declined card skips that date and keeps the series', s4.active === true && s4.failures === 1 && s4.lastDate === due && /declined/i.test(s4.lastError || '') && !(await repeatDoc('decline', due).get()).exists, s4);
const s4b = await sched('decline2');
ok('a second decline in a row stops the series', s4b.active === false && s4b.failures === 2 && /declined twice/.test(s4b.stoppedReason || ''), s4b);

// 5. Sources that can't repeat.
ok('a first journey not paid by card stops the series', (await sched('coins')).active === false && /paid by card/.test((await sched('coins')).stoppedReason));
ok('a cancelled first journey stops the series', (await sched('cancelled')).active === false && /cancelled/.test((await sched('cancelled')).stoppedReason));
ok("another client's journey stops the series", (await sched('theirs')).active === false && /another account/.test((await sched('theirs')).stoppedReason));
const s5 = await sched('checking');
ok('a first journey still being checked waits', s5.active === true && !s5.nextDate && !s5.stoppedReason, s5);
const s5b = await sched('legacy');
ok('an old-style schedule with no first journey is left alone', s5b.active === true && !s5b.stoppedReason && !s5b.nextDate, s5b);

// 6. Voucher.
const v = (await repeatDoc('voucher', due).get()).data() || {};
ok('a voucher is not repeated: the full fare is held', v.price === 185 && !v.voucherCode && fake.intents.get(v.stripePaymentIntentId)?.amount === 18500, v);

// 7. Never before the first journey.
const s7 = await sched('early');
ok("a schedule can't start before its first journey", s7.nextDate === day(37) && s7.active === true, s7);

server.close();
console.log(failures ? `\n${failures} repeat check(s) FAILED` : '\nAll repeat journey checks passed.');
process.exit(failures ? 1 : 0);
