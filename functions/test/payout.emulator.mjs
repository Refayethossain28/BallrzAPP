/**
 * Emulator integration test: driver payouts, run for real against a fake Stripe.
 *
 * Starts a small fake of the Stripe API on 127.0.0.1:12111 (the functions read
 * STRIPE_TEST_API, honoured only inside the emulator) and runs real trips
 * through the booking triggers and payout callables:
 *   1. A card trip pays its driver from its own charge when it completes.
 *   2. A trip the card payment can't cover, a team-made trip, and a driver
 *      with no payout account stay owed, each with the reason. With pay on
 *      arrival off, a client booking with no card payment goes to review.
 *   3. A convoy van that finishes before the lead is paid once the lead's
 *      payment is taken, from the lead's charge.
 *   4. A transfer whose answer was lost is found again, never sent twice.
 *   5. Pay out: each trip from its charge, the rest from the balance; a short
 *      balance leaves those rows owed; an account Stripe hasn't cleared is refused.
 *   6. The auto-pay switch turns the automatic part off.
 *   7. Payout status refresh, and a mock-mode account replaced by a real one.
 *   8. A payout interrupted part-way is settled against Stripe: recorded as
 *      paid if the money went, owed again if it didn't.
 *   9. The team collects a held fare before the trip completes: taken once,
 *      completing the trip doesn't charge again, the driver is still paid
 *      from that charge.
 *
 * Run:  npm run test:emulator:payout   (from functions/)
 */
import admin from 'firebase-admin';
import http from 'node:http';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
const FUNCTIONS_ORIGIN = process.env.FUNCTIONS_EMULATOR_ORIGIN || 'http://127.0.0.1:5001';
const STRIPE_PORT = Number(new URL(process.env.STRIPE_TEST_API || 'http://127.0.0.1:12111').port);
admin.initializeApp({ projectId: 'demo-apexvip' });
const db = admin.firestore();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = false;
const check = (cond, msg) => { if (!cond) { failed = true; console.error('  ✗ ' + msg); } else { console.log('  ✓ ' + msg); } };

async function waitFor(fn, tries = 80) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return null;
}

// ── Fake Stripe ─────────────────────────────────────────────────────────────
const fake = {
  intents: new Map(),     // pi id → PaymentIntent
  accounts: new Map(),    // acct id → Account
  transfers: [],          // every transfer made
  idem: new Map(),        // idempotency key → [status, body]
  balanceMinor: 0,        // available balance for transfers without a source
  loseAnswerFor: new Set(), // bookingIds whose transfer is made but answered with a 500
  captures: [],           // pi id of every successful capture
  seq: 0,
};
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

const err = (status, message) => [status, { error: { type: status >= 500 ? 'api_error' : 'invalid_request_error', message } }];

function chargeLeft(chargeId) {
  const pi = [...fake.intents.values()].find((x) => x.latest_charge === chargeId);
  if (!pi) return -1;
  const used = fake.transfers.filter((t) => t.source_transaction === chargeId).reduce((s, t) => s + t.amount - t.amount_reversed, 0);
  return pi.amount_received - used;
}

function route(method, path, query, body) {
  let m;
  if (method === 'GET' && (m = path.match(/^\/v1\/payment_intents\/([^/]+)$/))) {
    const pi = fake.intents.get(m[1]);
    return pi ? [200, pi] : err(404, 'No such payment_intent');
  }
  if (method === 'POST' && (m = path.match(/^\/v1\/payment_intents\/([^/]+)\/capture$/))) {
    const pi = fake.intents.get(m[1]);
    if (!pi || pi.status !== 'requires_capture') return err(400, 'PaymentIntent cannot be captured');
    const amount = Number(body.amount_to_capture) || pi.amount;
    Object.assign(pi, { status: 'succeeded', amount_received: amount, latest_charge: 'ch_' + pi.id.slice(3) });
    fake.captures.push(pi.id);
    return [200, pi];
  }
  if (method === 'GET' && (m = path.match(/^\/v1\/accounts\/([^/]+)$/))) {
    const a = fake.accounts.get(m[1]);
    return a ? [200, a] : err(404, 'No such account');
  }
  if (method === 'POST' && path === '/v1/accounts') {
    const a = { id: nextId('acct'), object: 'account', details_submitted: false, payouts_enabled: false, capabilities: { transfers: 'inactive' }, metadata: body.metadata || {} };
    fake.accounts.set(a.id, a);
    return [200, a];
  }
  if (method === 'POST' && path === '/v1/account_links') {
    if (!fake.accounts.has(body.account)) return err(400, 'No such account');
    return [200, { object: 'account_link', url: `https://connect.stripe.test/setup/${body.account}`, return_url: body.return_url, refresh_url: body.refresh_url }];
  }
  if (method === 'GET' && path === '/v1/transfers') {
    const group = query.get('transfer_group');
    const dest = query.get('destination');
    const data = fake.transfers.filter((t) => (!group || t.transfer_group === group) && (!dest || t.destination === dest));
    return [200, { object: 'list', has_more: false, url: '/v1/transfers', data: data.reverse() }];
  }
  if (method === 'POST' && path === '/v1/transfers') {
    const amount = Number(body.amount);
    const acct = fake.accounts.get(body.destination);
    if (!acct) return err(400, 'No such destination account');
    if (acct.capabilities.transfers !== 'active') return err(400, 'Destination account cannot receive transfers');
    if (body.source_transaction) {
      const left = chargeLeft(body.source_transaction);
      if (left < 0) return err(400, 'No such charge');
      if (amount > left) return err(400, 'Transfer amount exceeds the source transaction');
    } else {
      if (amount > fake.balanceMinor) return err(400, 'Insufficient available funds in your Stripe balance');
      fake.balanceMinor -= amount;
    }
    const t = {
      id: nextId('tr'), object: 'transfer', amount, amount_reversed: 0, reversed: false, currency: body.currency,
      destination: body.destination, source_transaction: body.source_transaction || null,
      transfer_group: body.transfer_group || null, metadata: body.metadata || {},
    };
    fake.transfers.push(t);
    if (t.metadata.bookingId && fake.loseAnswerFor.has(t.metadata.bookingId)) {
      fake.loseAnswerFor.delete(t.metadata.bookingId);
      return err(500, 'Something went wrong on our end');
    }
    return [200, t];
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
      out = route(req.method, url.pathname, url.searchParams, parseForm(raw));
      if (key && req.method === 'POST') fake.idem.set(key, out);
    }
    res.writeHead(out[0], { 'Content-Type': 'application/json', 'Request-Id': 'req_fake' });
    res.end(JSON.stringify(out[1]));
  });
});

// ── Emulator helpers ───────────────────────────────────────────────────────
function emulatorToken(uid) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: 'https://securetoken.google.com/demo-apexvip', aud: 'demo-apexvip',
    iat: now, exp: now + 3600, auth_time: now, sub: uid, user_id: uid, uid,
    firebase: { identities: {}, sign_in_provider: 'custom' },
  })}.`;
}

async function callRaw(name, uid, data) {
  const res = await fetch(`${FUNCTIONS_ORIGIN}/demo-apexvip/us-central1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${emulatorToken(uid)}` },
    body: JSON.stringify({ data: data ?? {} }),
  });
  return { ok: res.ok, body: await res.json().catch(() => ({})) };
}
async function call(name, uid, data) {
  const r = await callRaw(name, uid, data);
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body.result;
}

const DATE = '2027-04-01', TIME = '10:00';

/** A card hold the way checkout makes one. */
function hold(clientId, ref, amount) {
  const pi = {
    id: nextId('pi'), object: 'payment_intent', status: 'requires_capture', amount, amount_received: 0,
    currency: 'gbp', capture_method: 'manual', latest_charge: null, cancellation_reason: null,
    customer: 'cus_test', payment_method: 'pm_test',
    metadata: { kind: 'apexvip_booking', uid: clientId, bookingRef: ref, date: DATE, time: TIME },
  };
  fake.intents.set(pi.id, pi);
  return pi;
}

const booking = (clientId, ref, extra) => ({
  ref, status: 'confirmed', clientId, clientName: 'Payout Client',
  pickup: 'Mayfair', dropoff: 'Heathrow T5', location: 'london',
  serviceType: 'airport', date: DATE, time: TIME,
  baseFare: 150, price: 150, paymentStatus: 'pending',
  ...extra,
  createdAt: admin.firestore.FieldValue.serverTimestamp(),
});

const bookingData = async (id) => (await db.doc(`bookings/${id}`).get()).data() || {};
const row = async (id) => (await db.doc(`driver_payouts/${id}`).get()).data();
const tripTransfers = (id) => fake.transfers.filter((t) => t.metadata.bookingId === id);

async function addBooking(data, { verified } = {}) {
  const ref = await db.collection('bookings').add(data);
  if (verified) {
    const ok = await waitFor(async () => { const d = await bookingData(ref.id); return d.paymentVerified === true || d.fareFlagged ? d : null; });
    if (!ok || ok.fareFlagged) throw new Error(`booking ${data.ref} not verified: ${ok && ok.fareFlagReason}`);
  } else {
    await sleep(800); // let onBookingCreated finish before the trip moves on
  }
  return ref.id;
}

async function complete(id, driverId) {
  await db.doc(`bookings/${id}`).set({ status: 'accepted', driverId }, { merge: true });
  await sleep(400);
  await db.doc(`bookings/${id}`).set({ status: 'completed' }, { merge: true });
}

/** Wait for the ledger row to leave 'settling'/creation and land on a final state. */
const settledRow = (id, want) => waitFor(async () => {
  const r = await row(id);
  return r && (want ? want(r) : r.status === 'paid' || (r.status === 'owed' && r.autoPayNote)) ? r : null;
});

async function main() {
  await new Promise((r) => server.listen(STRIPE_PORT, '127.0.0.1', r));
  await db.doc('users/p-admin').set({ role: 'admin', name: 'Ops' });
  await db.doc('settings/business').set({ autoDriverPayouts: true });
  fake.accounts.set('acct_ready', { id: 'acct_ready', object: 'account', details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } });
  fake.accounts.set('acct_halfway', { id: 'acct_halfway', object: 'account', details_submitted: false, payouts_enabled: false, capabilities: { transfers: 'inactive' } });
  // Cached before this change: payoutsEnabled but no transfersActive — the
  // first payout checks Stripe and saves it.
  await db.doc('drivers/p-driver-a').set({ name: 'Driver A', payout: { provider: 'stripe', accountId: 'acct_ready', status: 'active', payoutsEnabled: true } });
  await db.doc('drivers/p-driver-b').set({ name: 'Driver B' });
  await db.doc('drivers/p-driver-c').set({ name: 'Driver C', payout: { provider: 'stripe', accountId: 'acct_halfway', status: 'onboarding' } });
  await db.doc('drivers/p-driver-m').set({ name: 'Driver M', payout: { provider: 'stripe', accountId: 'acct_mock_p-driver-m', status: 'active', payoutsEnabled: true, mock: true } });

  // ── 1. A card trip pays its driver from its own charge ────────────────────
  console.log('→ card trip completes…');
  const pi1 = hold('p-client-1', 'APX-P001', 15000);
  const t1 = await addBooking(booking('p-client-1', 'APX-P001', { stripePaymentIntentId: pi1.id }), { verified: true });
  await complete(t1, 'p-driver-a');
  const r1 = await settledRow(t1);
  const b1 = await bookingData(t1);
  check(b1.paymentStatus === 'captured' && pi1.status === 'succeeded', `card payment taken on completion (${b1.paymentStatus})`);
  check(r1 && r1.status === 'paid' && r1.paidBy === 'auto', `driver paid automatically (${r1 && r1.status} ${r1 && r1.autoPayNote || ''})`);
  const tr1 = tripTransfers(t1);
  check(tr1.length === 1 && tr1[0].amount === 12000 && tr1[0].destination === 'acct_ready', `one transfer of £120 (80% of £150) to the driver (${JSON.stringify(tr1.map((t) => t.amount))})`);
  check(tr1[0] && tr1[0].source_transaction === pi1.latest_charge && r1.sourceCharge === pi1.latest_charge, 'drawn from the trip\'s own charge');
  check(tr1[0] && tr1[0].transfer_group === `apexvip_${t1}` && r1.transferId === tr1[0].id, 'grouped under the trip and recorded on the ledger row');
  const dA = (await db.doc('drivers/p-driver-a').get()).data();
  check(dA.payout.transfersActive === true, 'driver account state checked with Stripe and saved');

  // ── 2. Trips that can't be paid from their own charge stay owed ───────────
  console.log('→ trips that stay owed…');
  // Paid mostly in ApexCoin: £50 on the card, the driver's share is £120.
  await db.doc('coin_ledger/redeem_p-client-2_APX-P002').set({ uid: 'p-client-2', type: 'redeem', amount: 100, ref: 'APX-P002' });
  const pi2 = hold('p-client-2', 'APX-P002', 5000);
  const t2 = await addBooking(booking('p-client-2', 'APX-P002', { stripePaymentIntentId: pi2.id }), { verified: true });
  await complete(t2, 'p-driver-a');
  const r2 = await settledRow(t2);
  check(r2 && r2.status === 'owed' && /more than is left/.test(r2.autoPayNote || ''), `share bigger than the card payment stays owed (${r2 && r2.autoPayNote})`);
  check(tripTransfers(t2).length === 0, 'no transfer attempted beyond the charge');
  // A booking the team made (admin console / WhatsApp desk): no card payment.
  const t3 = await addBooking(booking('p-admin', 'APX-P003', { source: 'whatsapp' }));
  check(!(await bookingData(t3)).fareFlagged, 'a booking the team made needs no card payment');
  await complete(t3, 'p-driver-a');
  const r3 = await settledRow(t3);
  check(r3 && r3.status === 'owed' && /Not paid by card/.test(r3.autoPayNote || ''), `team-made trip stays owed (${r3 && r3.autoPayNote})`);
  const pi4 = hold('p-client-4', 'APX-P004', 15000);
  const t4 = await addBooking(booking('p-client-4', 'APX-P004', { stripePaymentIntentId: pi4.id }), { verified: true });
  await complete(t4, 'p-driver-b');
  const r4 = await settledRow(t4);
  check(r4 && r4.status === 'owed' && /not set up payouts/.test(r4.autoPayNote || ''), `driver without a payout account stays owed (${r4 && r4.autoPayNote})`);

  // Pay on arrival is off: a client booking with no card payment goes to review.
  const cash = await addBooking(booking('p-client-8', 'APX-P008', { paymentMethod: 'cash' }));
  const fc = await waitFor(async () => { const d = await bookingData(cash); return d.fareFlagged ? d : null; });
  check(fc && /pay on arrival is switched off/.test(fc.fareFlagReason || '') && fc.paymentStatus === 'review', `client booking with no card payment flagged (${fc && fc.fareFlagReason})`);
  await sleep(800);
  check(!(await db.doc(`open_jobs/${cash}`).get()).exists, 'and not sent to drivers');
  // Fully covered by ApexCoin: nothing to pay, so no card needed.
  await db.doc('coin_ledger/redeem_p-client-9_APX-P009').set({ uid: 'p-client-9', type: 'redeem', amount: 150, ref: 'APX-P009' });
  const coinsOnly = await addBooking(booking('p-client-9', 'APX-P009'));
  const jc = await waitFor(async () => (await db.doc(`open_jobs/${coinsOnly}`).get()).exists);
  check(jc && !(await bookingData(coinsOnly)).fareFlagged, 'a booking ApexCoin pays in full is dispatched');

  // ── 3. Convoy: a van that finishes first is paid when the lead completes ──
  console.log('→ convoy…');
  const piC = hold('p-client-5', 'APX-C001', 30000);
  const lead = await addBooking(booking('p-client-5', 'APX-C001', { convoyId: 'cv-p1', convoyVan: 1, convoyTotal: 300, stripePaymentIntentId: piC.id }), { verified: true });
  const van2 = await db.collection('bookings').add(booking('p-client-5', 'APX-C001-2', { convoyId: 'cv-p1', convoyVan: 2 }));
  const covered = await waitFor(async () => (await bookingData(van2.id)).paymentStatus === 'covered_by_lead');
  check(!!covered, 'second van covered by the lead\'s payment');
  await complete(van2.id, 'p-driver-a');
  const rv = await settledRow(van2.id);
  check(rv && rv.status === 'owed' && /not been taken yet|Not paid by card/.test(rv.autoPayNote || ''), `van finishing first waits for the lead (${rv && rv.autoPayNote})`);
  await complete(lead, 'p-driver-a');
  const rl = await settledRow(lead);
  check(rl && rl.status === 'paid' && rl.sourceCharge === piC.latest_charge, 'lead van driver paid from the party\'s charge');
  const rv2 = await settledRow(van2.id, (r) => r.status === 'paid');
  check(rv2 && rv2.status === 'paid' && rv2.sourceCharge === piC.latest_charge && rv2.paidBy === 'auto', 'earlier van paid once the lead\'s payment was taken');
  const groupC = fake.transfers.filter((t) => t.transfer_group === `apexvip_${lead}`);
  check(groupC.length === 2 && groupC.every((t) => t.amount === 12000), `two £120 transfers from one charge (${groupC.map((t) => t.amount)})`);

  // ── 4. A lost answer is found again, not sent twice ───────────────────────
  console.log('→ transfer whose answer is lost…');
  const pi6 = hold('p-client-6', 'APX-P006', 15000);
  const t6 = await addBooking(booking('p-client-6', 'APX-P006', { stripePaymentIntentId: pi6.id }), { verified: true });
  fake.loseAnswerFor.add(t6);
  await complete(t6, 'p-driver-a');
  const r6 = await settledRow(t6);
  check(r6 && r6.status === 'owed' && /Automatic payout failed/.test(r6.autoPayNote || ''), `left owed when Stripe's answer was lost (${r6 && r6.autoPayNote})`);
  check(tripTransfers(t6).length === 1, 'though the transfer was in fact made');

  // ── 5. Pay out ────────────────────────────────────────────────────────────
  console.log('→ admin Pay out…');
  const refused = await callRaw('payoutDriver', 'p-client-1', { driverId: 'p-driver-a' });
  check(!refused.ok, 'non-admins can\'t pay out');
  fake.balanceMinor = 0;
  const p1 = await call('payoutDriver', 'p-admin', { driverId: 'p-driver-a' });
  check(p1.fromTrips === 1 && p1.left === 2 && /balance transfer failed/i.test(p1.note || ''), `balance short: the trip with a charge is paid, the rest stay owed (${JSON.stringify(p1)})`);
  check(tripTransfers(t6).length === 1, 'the lost transfer was found again, not sent twice');
  check((await row(t6)).status === 'paid' && (await row(t6)).transferId === tripTransfers(t6)[0].id, 'and its row now reads paid');
  check((await row(t2)).status === 'owed' && (await row(t3)).status === 'owed', 'rows the balance couldn\'t pay are owed again');
  fake.balanceMinor = 50000;
  const p2 = await call('payoutDriver', 'p-admin', { driverId: 'p-driver-a' });
  const bal = fake.transfers.filter((t) => !t.source_transaction && t.destination === 'acct_ready');
  check(p2.fromBalance === 2 && p2.fromBalanceAmount === 240 && p2.paid === 240 && !p2.left, `the rest paid from the balance (${JSON.stringify(p2)})`);
  check(bal.length === 1 && bal[0].amount === 24000, `in one £240 balance transfer (${bal.map((t) => t.amount)})`);
  check((await row(t2)).status === 'paid' && (await row(t3)).status === 'paid' && (await row(t3)).sourceCharge === null, 'both rows read paid, from the balance');
  const p3 = await call('payoutDriver', 'p-admin', { driverId: 'p-driver-a' });
  check(p3.count === 0, 'nothing left to pay');
  // Driver C: account Stripe hasn't cleared.
  await db.collection('driver_payouts').doc('manual-c1').set({ driverId: 'p-driver-c', bookingRef: 'APX-X', amount: 90, currency: 'GBP', status: 'owed', source: 'trip' });
  const pc = await callRaw('payoutDriver', 'p-admin', { driverId: 'p-driver-c' });
  check(!pc.ok && /can't receive money yet/.test(JSON.stringify(pc.body)), `account Stripe hasn't cleared is refused (${JSON.stringify(pc.body).slice(0, 120)})`);
  check((await row('manual-c1')).status === 'owed', 'and the row stays owed');
  // Driver C finishes onboarding; Pay out checks Stripe again and goes ahead.
  Object.assign(fake.accounts.get('acct_halfway'), { details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } });
  const pc2 = await call('payoutDriver', 'p-admin', { driverId: 'p-driver-c' });
  check(pc2.paid === 90 && pc2.fromBalance === 1, `after onboarding, Pay out works without the driver doing anything (${JSON.stringify(pc2)})`);

  // ── 6. The auto-pay switch ────────────────────────────────────────────────
  console.log('→ auto-pay turned off…');
  await db.doc('settings/business').set({ autoDriverPayouts: false }, { merge: true });
  const pi7 = hold('p-client-7', 'APX-P007', 15000);
  const t7 = await addBooking(booking('p-client-7', 'APX-P007', { stripePaymentIntentId: pi7.id }), { verified: true });
  await complete(t7, 'p-driver-a');
  await waitFor(async () => (await bookingData(t7)).paymentStatus === 'captured');
  await sleep(1500);
  const r7 = await row(t7);
  check(r7 && r7.status === 'owed' && !r7.autoPayNote && tripTransfers(t7).length === 0, 'trip stays owed for Pay out');
  const p7 = await call('payoutDriver', 'p-admin', { driverId: 'p-driver-a' });
  check(p7.fromTrips === 1 && tripTransfers(t7)[0] && tripTransfers(t7)[0].source_transaction === pi7.latest_charge, 'Pay out still draws it from the trip\'s charge');
  await db.doc('settings/business').set({ autoDriverPayouts: true }, { merge: true });

  // ── 7. Status refresh and mock-mode accounts ──────────────────────────────
  console.log('→ payout status…');
  const s1 = await call('getDriverPayoutStatus', 'p-driver-a');
  check(s1.payoutsEnabled === true && s1.transfersActive === true && s1.status === 'active', `onboarded driver reads active (${JSON.stringify(s1)})`);
  const sm = await call('getDriverPayoutStatus', 'p-driver-m');
  const dM = (await db.doc('drivers/p-driver-m').get()).data();
  check(sm.payoutsEnabled === false && !dM.payout.accountId && dM.payout.status === 'none', `mock-mode account cleared so the driver sets up for real (${JSON.stringify(dM.payout)})`);
  const link = await call('createDriverPayoutAccount', 'p-driver-m');
  check(/^acct_/.test(link.accountId) && !/mock/.test(link.accountId) && /connect\.stripe\.test/.test(link.url), `a real account and onboarding link are made (${link.accountId})`);
  const dM2 = (await db.doc('drivers/p-driver-m').get()).data();
  check(dM2.payout.accountId === link.accountId && dM2.payout.mock === false && dM2.payout.status === 'onboarding', 'saved on the driver');
  check(fake.accounts.has(link.accountId), 'the account exists at Stripe');

  // ── 8. Interrupted payouts ────────────────────────────────────────────────
  console.log('→ interrupted payouts…');
  fake.accounts.set('acct_r', { id: 'acct_r', object: 'account', details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } });
  await db.doc('drivers/p-driver-r').set({ name: 'Driver R', payout: { provider: 'stripe', accountId: 'acct_r', status: 'active', payoutsEnabled: true, transfersActive: true } });
  const old = Date.now() - 20 * 60_000;
  const base = { driverId: 'p-driver-r', currency: 'GBP', source: 'trip', status: 'settling' };
  const sent = (meta, extra) => { const t = { id: nextId('tr'), object: 'transfer', amount: 5000, amount_reversed: 0, reversed: false, currency: 'gbp', destination: 'acct_r', source_transaction: null, transfer_group: null, metadata: meta, ...extra }; fake.transfers.push(t); return t; };
  const autoSent = sent({ bookingId: 'rec1', driverId: 'p-driver-r' }, { transfer_group: 'apexvip_rec1', source_transaction: 'ch_rec1' });
  const balSent = sent({ driverId: 'p-driver-r', kind: 'balance', settlementId: 'stl_old_rec' });
  await db.doc('driver_payouts/rec1').set({ ...base, bookingRef: 'R1', amount: 50, settlementId: 'auto_rec1', settlingAt: old, transferGroup: 'apexvip_rec1' });
  await db.doc('driver_payouts/rec2').set({ ...base, bookingRef: 'R2', amount: 40, settlementId: 'auto_rec2', settlingAt: old });
  await db.doc('driver_payouts/rec3').set({ ...base, bookingRef: 'R3', amount: 50, settlementId: 'stl_old_rec', settlingAt: old });
  await db.doc('driver_payouts/rec4').set({ ...base, bookingRef: 'R4', amount: 30, settlementId: 'auto_rec4', settlingAt: Date.now() });
  await db.doc('driver_payouts/rec5').set({ ...base, bookingRef: 'R5', amount: 30, settlementId: 'stl_legacy' });
  const before = fake.transfers.length;
  const pr = await call('payoutDriver', 'p-admin', { driverId: 'p-driver-r' });
  const [x1, x2, x3, x4, x5] = await Promise.all(['rec1', 'rec2', 'rec3', 'rec4', 'rec5'].map(row));
  check(x1.status === 'paid' && x1.transferId === autoSent.id && x1.paidBy === 'auto' && x1.sourceCharge === 'ch_rec1', `automatic payout that went through is recorded (${x1.status} ${x1.transferId})`);
  check(x3.status === 'paid' && x3.transferId === balSent.id && x3.paidBy === 'admin', `balance payout that went through is recorded (${x3.status} ${x3.transferId})`);
  check(x2.status === 'paid' && x2.transferId !== autoSent.id && x2.sourceCharge === null, `one that never went is owed again, then paid by this Pay out (${x2.status})`);
  check(pr.count === 1 && pr.paid === 40 && fake.transfers.length === before + 1, `only that one is sent now (${JSON.stringify(pr)})`);
  check(x4.status === 'settling' && x5.status === 'settling', 'a payout still in progress, and old claims with no timestamp, are left alone');

  // ── 9. The team collects a held fare before the trip completes ────────────
  console.log('→ admin collects a held fare early…');
  const pi9 = hold('p-client-9', 'APX-P009', 15000);
  const t9 = await addBooking(booking('p-client-9', 'APX-P009', { stripePaymentIntentId: pi9.id }), { verified: true });
  check((await bookingData(t9)).paymentStatus === 'authorized', 'card held at booking ("Card held")');
  const byDriver = await callRaw('manageBookingPayment', 'p-driver-a', { bookingId: t9, action: 'collect', idempotencyKey: 'k9-driver' });
  check(!byDriver.ok && pi9.status === 'requires_capture', 'only the team can collect');
  const c9 = await call('manageBookingPayment', 'p-admin', { bookingId: t9, action: 'collect', idempotencyKey: 'k9' });
  const b9 = await bookingData(t9);
  check(c9.paymentStatus === 'captured' && b9.paymentStatus === 'captured' && !!b9.paymentCapturedAt, `fare collected ("Charged") before the trip (${c9.paymentStatus})`);
  check(pi9.status === 'succeeded' && pi9.amount_received === 15000, 'the full £150 taken from the hold');
  const twice = await callRaw('manageBookingPayment', 'p-admin', { bookingId: t9, action: 'collect', idempotencyKey: 'k9-again' });
  check(!twice.ok && /already charged/.test(JSON.stringify(twice.body)), 'collecting again is refused');
  await complete(t9, 'p-driver-a');
  const r9 = await settledRow(t9);
  check(fake.captures.filter((id) => id === pi9.id).length === 1 && (await bookingData(t9)).paymentStatus === 'captured', 'completing the trip doesn\'t charge again');
  const tr9 = tripTransfers(t9);
  check(r9 && r9.status === 'paid' && tr9.length === 1 && tr9[0].amount === 12000 && tr9[0].source_transaction === pi9.latest_charge,
    `driver still paid £120 from that charge (${r9 && r9.status} ${JSON.stringify(tr9.map((t) => t.amount))})`);
}

main()
  .then(() => { server.close(); if (failed) { console.error('\nPayout emulator test FAILED'); process.exit(1); } console.log('\nPayout emulator test passed'); process.exit(0); })
  .catch((e) => { server.close(); console.error(e); process.exit(1); });
