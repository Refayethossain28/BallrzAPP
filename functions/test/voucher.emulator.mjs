/**
 * Emulator integration test: vouchers, run for real.
 *
 * Boots the actual callable + booking triggers in the Functions emulator:
 *   1. checkVoucher (as a signed-in client) accepts a live code and refuses
 *      unknown, expired, paused and used-up ones.
 *   2. A booking with a voucher counts the use, is marked voucherVerified and
 *      dispatched; the same client can't use a once-per-client code again.
 *   3. A single-use code's last use can't be taken twice: the second booking
 *      is flagged for review and not dispatched.
 *   4. A booking that takes more off than the voucher allows is flagged.
 *   5. A voucher covering the whole fare books with nothing to collect.
 *   6. A convoy counts the voucher once across its vans.
 *   7. Cancelling gives the use back.
 *
 * Run:  npm run test:emulator:voucher   (from functions/)
 */
import admin from 'firebase-admin';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
const FUNCTIONS_ORIGIN = process.env.FUNCTIONS_EMULATOR_ORIGIN || 'http://127.0.0.1:5001';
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

function emulatorToken(uid) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: 'https://securetoken.google.com/demo-apexvip', aud: 'demo-apexvip',
    iat: now, exp: now + 3600, auth_time: now, sub: uid, user_id: uid, uid,
    firebase: { identities: {}, sign_in_provider: 'custom' },
  })}.`;
}

async function call(name, uid, data) {
  const res = await fetch(`${FUNCTIONS_ORIGIN}/demo-apexvip/us-central1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${emulatorToken(uid)}` },
    body: JSON.stringify({ data: data ?? {} }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${name} ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body.result;
}

const booking = (clientId, ref, extra) => ({
  ref, status: 'confirmed', clientId, clientName: 'Voucher Client',
  pickup: 'Mayfair', dropoff: 'Heathrow T5', location: 'london',
  serviceType: 'airport', date: '2027-03-01', time: '09:00',
  baseFare: 185, discount: 37, price: 148, paymentStatus: 'pending',
  ...extra,
  createdAt: admin.firestore.FieldValue.serverTimestamp(),
});

/** Wait until onBookingCreated has settled a booking (verified, flagged or dispatched). */
const settled = (id) => waitFor(async () => {
  const d = (await db.doc(`bookings/${id}`).get()).data() || {};
  return (d.voucherVerified || d.fareFlagged) ? d : null;
});

async function main() {
  await db.doc('settings/dispatch').set({ mode: 'broadcast' });
  await db.doc('vouchers/VIP-TEST-0001').set({ code: 'VIP-TEST-0001', kind: 'percent', value: 20, maxUses: 1, used: 0, active: true, oncePerClient: true, expires: '' });
  await db.doc('vouchers/WELCOME10').set({ code: 'WELCOME10', kind: 'percent', value: 10, maxUses: 0, used: 0, active: true, oncePerClient: true, expires: '' });
  await db.doc('vouchers/OLD-CODE').set({ code: 'OLD-CODE', kind: 'amount', value: 20, maxUses: 0, used: 0, active: true, expires: '2020-01-01' });
  await db.doc('vouchers/PAUSED').set({ code: 'PAUSED', kind: 'amount', value: 20, maxUses: 0, used: 0, active: false });
  await db.doc('vouchers/FREE-RIDE').set({ code: 'FREE-RIDE', kind: 'percent', value: 100, maxUses: 5, used: 0, active: true, oncePerClient: true });
  await db.doc('vouchers/PARTY50').set({ code: 'PARTY50', kind: 'amount', value: 50, maxUses: 1, used: 0, active: true, oncePerClient: true });

  // ── 1. checkVoucher ───────────────────────────────────────────────────────
  console.log('→ checkVoucher…');
  const ok = await call('checkVoucher', 'v-client-1', { code: ' vip-test-0001 ' });
  check(ok.ok === true && ok.code === 'VIP-TEST-0001' && ok.kind === 'percent' && ok.value === 20, `live code accepted (${JSON.stringify(ok)})`);
  check(ok.label === '20% off', `label reads "20% off" (got "${ok.label}")`);
  const unknown = await call('checkVoucher', 'v-client-1', { code: 'NOPE-NOPE' });
  check(unknown.ok === false && /isn't valid/.test(unknown.message), `unknown code refused (${unknown.message})`);
  const expired = await call('checkVoucher', 'v-client-1', { code: 'OLD-CODE' });
  check(expired.ok === false && /expired/.test(expired.message), `expired code refused (${expired.message})`);
  const paused = await call('checkVoucher', 'v-client-1', { code: 'PAUSED' });
  check(paused.ok === false && /no longer active/.test(paused.message), `paused code refused (${paused.message})`);
  let anonRefused = false;
  try {
    const res = await fetch(`${FUNCTIONS_ORIGIN}/demo-apexvip/us-central1/checkVoucher`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { code: 'WELCOME10' } }),
    });
    anonRefused = res.status === 401;
  } catch (_) { /* refused */ }
  check(anonRefused, 'signed-out callers are refused');

  // ── 2. A booking counts the use and dispatches ────────────────────────────
  console.log('→ booking with a voucher…');
  const b1 = await db.collection('bookings').add(booking('v-client-1', 'APX-V001', { voucherCode: 'VIP-TEST-0001' }));
  const s1 = await settled(b1.id);
  check(s1 && s1.voucherVerified === true && !s1.fareFlagged, `booking verified (${JSON.stringify(s1 && { v: s1.voucherVerified, f: s1.fareFlagReason })})`);
  const job1 = await waitFor(async () => (await db.doc(`open_jobs/${b1.id}`).get()).exists);
  check(!!job1, 'voucher booking was dispatched');
  const v1 = (await db.doc('vouchers/VIP-TEST-0001').get()).data();
  check(v1.used === 1, `use counted (used=${v1.used})`);
  const r1 = (await db.doc(`vouchers/VIP-TEST-0001/redemptions/v-client-1_APX-V001`).get()).data();
  check(r1 && r1.bookingRef === 'APX-V001' && r1.discount === 37 && r1.clientId === 'v-client-1', 'redemption row records who, which booking and how much');
  const after = await call('checkVoucher', 'v-client-2', { code: 'VIP-TEST-0001' });
  check(after.ok === false && /already been used/.test(after.message), `single-use code now refused (${after.message})`);

  // ── 3. The last use can't be taken twice ──────────────────────────────────
  console.log('→ second booking on a used-up code…');
  const b2 = await db.collection('bookings').add(booking('v-client-2', 'APX-V002', { voucherCode: 'VIP-TEST-0001' }));
  const s2 = await settled(b2.id);
  check(s2 && s2.fareFlagged === true && /already been used/.test(s2.fareFlagReason || ''), `flagged for review (${s2 && s2.fareFlagReason})`);
  check(s2 && s2.paymentStatus === 'review', 'payment parked for review');
  await sleep(1500);
  check(!(await db.doc(`open_jobs/${b2.id}`).get()).exists, 'not dispatched');
  check((await db.doc('vouchers/VIP-TEST-0001').get()).data().used === 1, 'use count unchanged');

  // Once per client: the same client can't use WELCOME10 twice.
  const w1 = await db.collection('bookings').add(booking('v-client-3', 'APX-W001', { voucherCode: 'WELCOME10', discount: 19, price: 166 }));
  const sw1 = await settled(w1.id);
  check(sw1 && sw1.voucherVerified === true, '10% voucher accepted');
  const again = await call('checkVoucher', 'v-client-3', { code: 'WELCOME10' });
  check(again.ok === false && /You've already used/.test(again.message), `same client refused a second time (${again.message})`);
  const someoneElse = await call('checkVoucher', 'v-client-4', { code: 'WELCOME10' });
  check(someoneElse.ok === true, 'another client can still use it');

  // ── 4. Taking more off than allowed ───────────────────────────────────────
  console.log('→ over-discounted booking…');
  const greedy = await db.collection('bookings').add(booking('v-client-4', 'APX-W002', { voucherCode: 'WELCOME10', discount: 90, price: 95 }));
  const sg = await settled(greedy.id);
  check(sg && sg.fareFlagged === true && /more than the voucher allows/.test(sg.fareFlagReason || ''), `flagged (${sg && sg.fareFlagReason})`);
  check((await db.doc('vouchers/WELCOME10').get()).data().used === 1, 'a refused booking does not use up the code');

  // ── 5. A free ride ────────────────────────────────────────────────────────
  console.log('→ voucher covering the whole fare…');
  const free = await db.collection('bookings').add(booking('v-client-5', 'APX-F001', { voucherCode: 'FREE-RIDE', discount: 185, price: 0 }));
  const sf = await settled(free.id);
  check(sf && sf.voucherVerified === true && !sf.fareFlagged, `free ride accepted (${sf && sf.fareFlagReason})`);
  const sf2 = await waitFor(async () => { const d = (await db.doc(`bookings/${free.id}`).get()).data(); return d.paymentStatus === 'voucher' ? d : null; });
  check(!!sf2, 'payment reads "voucher" — nothing to collect');
  check(!!(await waitFor(async () => (await db.doc(`open_jobs/${free.id}`).get()).exists)), 'free ride dispatched');

  // ── 6. A convoy counts once ───────────────────────────────────────────────
  console.log('→ convoy with a £50 voucher…');
  const batch = db.batch();
  const vans = [1, 2, 3].map(() => db.collection('bookings').doc());
  vans.forEach((ref, i) => batch.set(ref, booking('v-client-6', i === 0 ? 'APX-C001' : `APX-C001-${i + 1}`, {
    voucherCode: 'PARTY50', vehicleId: 'vClass', baseFare: 200, discount: 16.67, price: 183.33,
    convoyId: 'APX-C001', convoyVan: i + 1, convoySize: 3, convoyTotal: 550,
  })));
  await batch.commit();
  const sc = await Promise.all(vans.map((r) => settled(r.id)));
  check(sc.every((d) => d && d.voucherVerified === true && !d.fareFlagged), `every van verified (${sc.map((d) => d && (d.fareFlagReason || 'ok')).join(', ')})`);
  const vp = (await db.doc('vouchers/PARTY50').get()).data();
  check(vp.used === 1, `single-use code counted once for the whole party (used=${vp.used})`);

  // A convoy a voucher covers in full: every van reads "voucher".
  await db.doc('vouchers/FREE-PARTY').set({ code: 'FREE-PARTY', kind: 'percent', value: 100, maxUses: 1, used: 0, active: true, oncePerClient: true });
  const fb = db.batch();
  const fvans = [1, 2].map(() => db.collection('bookings').doc());
  fvans.forEach((ref, i) => fb.set(ref, booking('v-client-7', i === 0 ? 'APX-C002' : 'APX-C002-2', {
    voucherCode: 'FREE-PARTY', vehicleId: 'vClass', baseFare: 250, discount: 250, price: 0,
    convoyId: 'APX-C002', convoyVan: i + 1, convoySize: 2, convoyTotal: 0,
  })));
  await fb.commit();
  const fsettled = await waitFor(async () => {
    const ds = await Promise.all(fvans.map(async (r) => (await db.doc(`bookings/${r.id}`).get()).data()));
    return ds.every((d) => d.paymentStatus === 'voucher') ? ds : null;
  });
  await sleep(1500);
  const fds = await Promise.all(fvans.map(async (r) => (await db.doc(`bookings/${r.id}`).get()).data()));
  check(!!fsettled && fds.every((d) => d.paymentStatus === 'voucher' && d.voucherVerified === true), `free convoy: every van reads "voucher" (${fds.map((d) => d.paymentStatus).join(', ')})`);

  // ── 7. Cancelling gives the use back ──────────────────────────────────────
  console.log('→ cancelling the first booking…');
  await db.doc(`bookings/${b1.id}`).set({ status: 'cancelled', cancelledBy: 'client' }, { merge: true });
  const back = await waitFor(async () => (await db.doc('vouchers/VIP-TEST-0001').get()).data().used === 0);
  check(!!back, 'use given back (used=0)');
  const rr = (await db.doc(`vouchers/VIP-TEST-0001/redemptions/v-client-1_APX-V001`).get()).data();
  check(rr && rr.released === true, 'redemption kept for the record, marked released');
  const reuse = await call('checkVoucher', 'v-client-1', { code: 'VIP-TEST-0001' });
  check(reuse.ok === true, 'the same person can use it again');

  // A convoy gives it back only once every van is cancelled.
  await db.doc(`bookings/${vans[1].id}`).set({ status: 'cancelled', cancelledBy: 'client' }, { merge: true });
  await sleep(2500);
  check((await db.doc('vouchers/PARTY50').get()).data().used === 1, 'one van cancelled: still counted');
  await db.doc(`bookings/${vans[0].id}`).set({ status: 'cancelled', cancelledBy: 'client' }, { merge: true });
  await sleep(1500);
  await db.doc(`bookings/${vans[2].id}`).set({ status: 'cancelled', cancelledBy: 'client' }, { merge: true });
  const partyBack = await waitFor(async () => (await db.doc('vouchers/PARTY50').get()).data().used === 0);
  check(!!partyBack, 'whole convoy cancelled: use given back');

  if (failed) { console.error('\nVOUCHER EMULATOR TEST FAILED'); process.exit(1); }
  console.log('\nvoucher emulator test passed');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
