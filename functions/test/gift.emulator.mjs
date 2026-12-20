/**
 * Emulator integration test: gift cards, paid for real against a fake Stripe.
 *
 * Runs the real callables (compiled lib/index.js, called directly) with the
 * Functions emulator running the booking triggers, and a small fake of the
 * Stripe API on 127.0.0.1:12111 (STRIPE_TEST_API, honoured only in the emulator):
 *   1. A gift checkout needs a signed-in account and a whole-pound amount from
 *      £25 to £1,000; it opens one ordinary card payment and records the gift
 *      as pending. Retrying with the same key opens nothing new.
 *   2. No code is issued until Stripe says the payment succeeded, and only the
 *      buyer can ask for it.
 *   3. Once paid, one single-use £ voucher is issued, once, however often it
 *      is asked for; the hourly sweep issues gifts whose buyer left after paying.
 *   4. A cancelled payment, or a gift that no longer matches its payment,
 *      issues nothing.
 *   5. The recipient can check the code and book with it; it can't be used twice.
 *
 * Run:  npm run test:emulator:gift   (from functions/)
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

// ── Fake Stripe: customers and ordinary (captured) card payments ───────────
const fake = { intents: new Map(), idem: new Map(), customers: 0, seq: 0 };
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
const err = (status, message) => [status, { error: { type: 'invalid_request_error', message } }];
function route(method, path, body) {
  let m;
  if (method === 'POST' && path === '/v1/customers') {
    fake.customers++;
    return [200, { id: nextId('cus'), object: 'customer', email: body.email || null, metadata: body.metadata || {} }];
  }
  if (method === 'POST' && path === '/v1/payment_intents') {
    const pi = {
      id: nextId('pi'), object: 'payment_intent', status: 'requires_payment_method', livemode: false,
      client_secret: '', amount: Number(body.amount), amount_received: 0, currency: body.currency,
      capture_method: body.capture_method || 'automatic', customer: body.customer, metadata: body.metadata || {},
      description: body.description,
    };
    pi.client_secret = `${pi.id}_secret_fake`;
    fake.intents.set(pi.id, pi);
    return [200, pi];
  }
  if (method === 'GET' && (m = path.match(/^\/v1\/payment_intents\/([^/]+)$/))) {
    const pi = fake.intents.get(m[1]);
    return pi ? [200, pi] : err(404, 'No such payment_intent');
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

/** What the buyer's card form does once the card is accepted. */
function pay(id) { const pi = fake.intents.get(id); pi.status = 'succeeded'; pi.amount_received = pi.amount; }

// ── Callers ─────────────────────────────────────────────────────────────────
const as = (uid, provider = 'password') => ({ uid, token: { email: `${uid}@example.test`, firebase: { sign_in_provider: provider } } });
const checkout = (auth, data) => fns.createGiftCheckout.run({ auth, data });
const issue = (auth, intentId) => fns.issueGiftVoucher.run({ auth, data: { intentId } });
const sweep = () => fns.issuePendingGifts.run({ scheduleTime: new Date().toISOString() });
async function refused(p, code) {
  try { await p; return false; } catch (e) { return e && e.code === code ? true : (console.log('   got', e && e.code, e && e.message), false); }
}
const giftVouchers = async (intentId) => (await db.collection('vouchers').where('giftIntentId', '==', intentId).get()).docs;

async function main() {
  await db.doc('settings/dispatch').set({ mode: 'broadcast' });
  await db.doc('users/buyer1').set({ name: 'Ada Buyer' });

  // ── 1. Checkout ───────────────────────────────────────────────────────────
  console.log('→ gift checkout…');
  ok('signed-out buyer refused', await refused(checkout(undefined, { amount: 150, idempotencyKey: 'k0' }), 'unauthenticated'));
  ok('anonymous account refused', await refused(checkout(as('anon1', 'anonymous'), { amount: 150, idempotencyKey: 'k0' }), 'unauthenticated'));
  for (const amount of [10, 24, 75.5, 1001, 'lots']) {
    ok(`amount ${JSON.stringify(amount)} refused`, await refused(checkout(as('buyer1'), { amount, idempotencyKey: 'k0' }), 'invalid-argument'));
  }
  ok('missing idempotency key refused', await refused(checkout(as('buyer1'), { amount: 150 }), 'invalid-argument'));
  ok('nothing charged for refused checkouts', fake.intents.size === 0);

  const c1 = await checkout(as('buyer1'), { amount: 150, idempotencyKey: 'k1' });
  ok('checkout returns a card form secret', !!c1.clientSecret && /^pi_/.test(c1.intentId) && c1.amount === 150, c1);
  const pi1 = fake.intents.get(c1.intentId);
  ok('one ordinary payment for £150, captured on payment', pi1 && pi1.amount === 15000 && pi1.currency === 'gbp' && pi1.capture_method === 'automatic', pi1);
  ok('payment tagged as this buyer\'s gift', pi1 && pi1.metadata.kind === 'apexvip_gift' && pi1.metadata.uid === 'buyer1' && pi1.metadata.amountMinor === '15000', pi1 && pi1.metadata);
  const g1 = (await db.doc(`gifts/${c1.intentId}`).get()).data();
  ok('gift recorded as pending for the buyer', g1 && g1.status === 'pending' && g1.buyerId === 'buyer1' && g1.amount === 150 && g1.buyerName === 'Ada Buyer', g1);
  const again = await checkout(as('buyer1'), { amount: 150, idempotencyKey: 'k1' });
  ok('a retried checkout reuses the same payment', again.intentId === c1.intentId && fake.intents.size === 1, { again: again.intentId, n: fake.intents.size });

  // ── 2. Nothing before payment; only the buyer ─────────────────────────────
  console.log('→ before payment…');
  const early = await issue(as('buyer1'), c1.intentId);
  ok('unpaid gift stays pending, no code', early.status === 'pending' && !early.code, early);
  ok('no voucher before payment', (await giftVouchers(c1.intentId)).length === 0);
  ok('another account cannot ask for the code', await refused(issue(as('stranger'), c1.intentId), 'not-found'));
  ok('a made-up payment id is refused', await refused(issue(as('buyer1'), 'pi_000999'), 'not-found'));

  // ── 3. Paid: one code, once ───────────────────────────────────────────────
  console.log('→ after payment…');
  pay(c1.intentId);
  const r1 = await issue(as('buyer1'), c1.intentId);
  ok('paid gift issues a code', r1.status === 'issued' && /^GIFT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(r1.code || ''), r1);
  const y = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric' }).format(new Date()));
  ok('code works for two years', typeof r1.expires === 'string' && r1.expires.startsWith(String(y + 2)), r1.expires);
  const v1 = (await db.doc(`vouchers/${r1.code}`).get()).data();
  ok('voucher: single-use £150 off, active', v1 && v1.kind === 'amount' && v1.value === 150 && v1.maxUses === 1 && v1.used === 0 && v1.active === true && v1.gift === true, v1);
  ok('voucher note names the buyer', v1 && /Gift card £150 from Ada Buyer/.test(v1.note || ''), v1 && v1.note);
  const r1b = await issue(as('buyer1'), c1.intentId);
  ok('asking again returns the same code', r1b.code === r1.code);
  await sweep();
  ok('still exactly one voucher for the payment', (await giftVouchers(c1.intentId)).length === 1);
  const g1b = (await db.doc(`gifts/${c1.intentId}`).get()).data();
  ok('gift shows issued with its code for the buyer', g1b.status === 'issued' && g1b.code === r1.code && g1b.expires === r1.expires, g1b);

  console.log('→ the buyer closed the app after paying…');
  const c2 = await checkout(as('buyer1'), { amount: 185, idempotencyKey: 'k2' });
  pay(c2.intentId);
  await sweep();
  const g2 = (await db.doc(`gifts/${c2.intentId}`).get()).data();
  ok('hourly sweep issues it', g2.status === 'issued' && /^GIFT-/.test(g2.code || ''), g2);
  ok('its voucher is worth £185', ((await db.doc(`vouchers/${g2.code}`).get()).data() || {}).value === 185);
  ok('a different code from the first gift', g2.code !== r1.code);

  // ── 4. Nothing for an unpaid or altered gift ──────────────────────────────
  console.log('→ cancelled and altered gifts…');
  const c3 = await checkout(as('buyer1'), { amount: 50, idempotencyKey: 'k3' });
  fake.intents.get(c3.intentId).status = 'canceled';
  await sweep();
  const g3 = (await db.doc(`gifts/${c3.intentId}`).get()).data();
  ok('cancelled payment: gift failed, no code', g3.status === 'failed' && !g3.code && (await giftVouchers(c3.intentId)).length === 0, g3);
  const c4 = await checkout(as('buyer1'), { amount: 25, idempotencyKey: 'k4' });
  pay(c4.intentId);
  await db.doc(`gifts/${c4.intentId}`).update({ amount: 1000 }); // not possible from the app; the server must still refuse
  const r4 = await issue(as('buyer1'), c4.intentId);
  ok('a gift that no longer matches its payment issues nothing', r4.status === 'failed' && !r4.code && (await giftVouchers(c4.intentId)).length === 0, r4);

  // ── 5. The recipient uses it ──────────────────────────────────────────────
  console.log('→ the recipient books with it…');
  const chk = await fns.checkVoucher.run({ auth: as('friend1'), data: { code: r1.code.toLowerCase() } });
  ok('recipient\'s check: £150 off', chk.ok === true && chk.kind === 'amount' && chk.value === 150 && chk.label === '£150 off', chk);
  const booking = (clientId, ref, extra) => ({
    ref, status: 'confirmed', clientId, clientName: 'Gift Friend',
    pickup: 'Mayfair', dropoff: 'Heathrow T5', location: 'london', serviceType: 'airport',
    date: '2027-03-01', time: '09:00', baseFare: 185, discount: 150, price: 35, paymentStatus: 'pending',
    voucherCode: r1.code, ...extra, createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  const settled = (id) => waitFor(async () => { const d = (await db.doc(`bookings/${id}`).get()).data() || {}; return (d.voucherVerified || d.fareFlagged) ? d : null; });
  // Covered in full by the gift (the voucher system's own tests cover a
  // part-paid fare): a £150 journey with nothing left to collect.
  const b1 = await db.collection('bookings').add(booking('friend1', 'APX-GIFT01', { baseFare: 150, discount: 150, price: 0 }));
  const s1 = await settled(b1.id);
  ok('booking with the gift is accepted', s1 && s1.voucherVerified === true && !s1.fareFlagged, s1 && { f: s1.fareFlagReason });
  ok('the gift is now used', ((await db.doc(`vouchers/${r1.code}`).get()).data() || {}).used === 1);
  const b2 = await db.collection('bookings').add(booking('friend2', 'APX-GIFT02', { baseFare: 150, discount: 150, price: 0 }));
  const s2 = await settled(b2.id);
  ok('a second booking with the same gift is held for review', s2 && s2.fareFlagged === true, s2 && s2.fareFlagReason);
  const chk2 = await fns.checkVoucher.run({ auth: as('friend3'), data: { code: r1.code } });
  ok('the used gift no longer checks out', chk2.ok === false, chk2);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error(e);
} finally {
  server.close();
}
console.log(failures ? `\n${failures} gift check(s) FAILED` : '\nall gift checks passed');
process.exit(failures ? 1 : 0);
