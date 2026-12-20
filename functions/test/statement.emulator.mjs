/**
 * Emulator integration test: statements and receipts by email.
 *
 * Runs the real emailStatement callable (compiled lib/index.js, called
 * directly) against the Firestore emulator, with emails captured in
 * email_outbox (EMAIL_TEST_OUTBOX, honoured only in the emulator):
 *   1. It needs a signed-in account with an email, and a real month.
 *   2. A month's statement lists only that client's charged bookings for that
 *      month, goes to the address they sign in with, and carries the CSV.
 *   3. A receipt is for one booking the caller owns and has been charged for.
 *   4. A month with nothing charged sends nothing.
 *
 * Run:  npm run test:emulator:statement   (from functions/)
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
process.env.GCLOUD_PROJECT ||= 'demo-apexvip';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FUNCTIONS_EMULATOR = 'true';
process.env.EMAIL_TEST_OUTBOX = '1';
const admin = require('firebase-admin');
const fns = require('../lib/index.js');
const db = admin.firestore();

let failures = 0;
const ok = (n, c, x) => { if (c) console.log('ok  –', n); else { failures++; console.log('FAIL–', n, x !== undefined ? JSON.stringify(x) : ''); } };
const as = (uid, provider = 'password', email = `${uid}@example.test`) => ({ uid, token: { email, firebase: { sign_in_provider: provider } } });
const send = (auth, data) => fns.emailStatement.run({ auth, data });
async function refused(p, code) {
  try { await p; return false; } catch (e) { return e && e.code === code ? true : (console.log('   got', e && e.code, e && e.message), false); }
}
const outbox = async () => (await db.collection('email_outbox').get()).docs.map((d) => d.data());

async function main() {
  const b = db.collection('bookings');
  await Promise.all([
    b.doc('s-1').set({ clientId: 'acme', ref: 'APX-AAAAAA', date: '2026-12-03', time: '09:00', pickup: 'Mayfair', airport: 'Heathrow T5', serviceLabel: 'Airport Transfer', status: 'completed', price: 185, vat: 31, costCode: 'MKTG-26' }),
    b.doc('s-2').set({ clientId: 'acme', ref: 'APX-BBBBBB', date: '2026-12-01', time: '18:30', pickup: 'Soho', dropoff: 'Canary Wharf', serviceLabel: 'Point to Point', status: 'completed', price: 64.5 }),
    b.doc('s-3').set({ clientId: 'acme', ref: 'APX-CCCCCC', date: '2026-12-10', time: '07:00', pickup: 'Chelsea', dropoff: 'Gatwick', status: 'cancelled', paymentStatus: 'cancel_fee_captured', stripeCapturedMinor: 9750, costCode: 'MKTG-26' }),
    b.doc('s-4').set({ clientId: 'acme', ref: 'APX-DDDDDD', date: '2026-12-22', time: '10:00', status: 'confirmed', price: 300 }),
    b.doc('s-5').set({ clientId: 'acme', ref: 'APX-EEEEEE', date: '2026-11-20', time: '10:00', status: 'completed', price: 120, vat: 20 }),
    b.doc('s-6').set({ clientId: 'other', ref: 'APX-ZZZZZZ', date: '2026-12-05', time: '12:00', status: 'completed', price: 999 }),
  ]);

  // 1. Who and what
  ok('signed-out callers are refused', await refused(send(undefined, { month: '2026-12' }), 'unauthenticated'));
  ok('guest (anonymous) callers are refused', await refused(send(as('acme', 'anonymous'), { month: '2026-12' }), 'unauthenticated'));
  ok('an account with no email is told to use Share', await refused(send(as('acme', 'phone', null), { month: '2026-12' }), 'failed-precondition'));
  ok('a month must be YYYY-MM', await refused(send(as('acme'), { month: '2026-13' }), 'invalid-argument'));
  ok('a month is required without a booking', await refused(send(as('acme'), {}), 'invalid-argument'));
  ok('nothing sent yet', (await outbox()).length === 0);

  // 2. The month
  const r = await send(as('acme'), { month: '2026-12' });
  ok('December is emailed to the sign-in address', r.emailed === true && r.to === 'acme@example.test', r);
  ok('it counts the two journeys and the late-cancel fee', r.count === 3 && r.total === 347, r);
  let mail = await outbox();
  ok('one email in the outbox', mail.length === 1, mail.length);
  const m = mail[0] || {};
  ok('subject names the month', m.subject === 'Your ApexVIP statement for December 2026', m.subject);
  ok('the body lists the bookings', /APX-AAAAAA/.test(m.text) && /APX-BBBBBB/.test(m.text) && /Late cancellation fee/.test(m.text), m.text);
  ok('the body leaves out unbilled, other-month and other-client bookings', !/APX-DDDDDD|APX-EEEEEE|APX-ZZZZZZ/.test(m.text), m.text);
  ok('the body totals and says it is not a VAT invoice', /Total charged: £347\.00/.test(m.text) && /not a VAT invoice/.test(m.text), m.text);
  const att = (m.attachments || [])[0] || {};
  ok('the CSV is attached', att.filename === 'apexvip-statement-2026-12.csv' && att.type === 'text/csv', att);
  ok('the CSV has a row per line and a total', (att.text || '').trim().split('\r\n').length === 5 && /\r\nTotal,,,,,,347\.00,58\.00\r\n$/.test(att.text || ''), att.text);

  // 3. Receipts
  const rc = await send(as('acme'), { bookingId: 's-1' });
  ok('a receipt for an owned, charged booking is emailed', rc.emailed === true && rc.count === 1 && rc.total === 185, rc);
  mail = await outbox();
  const rm = mail.find((x) => /receipt/.test(x.subject)) || {};
  ok('the receipt names its reference', rm.subject === 'Your ApexVIP receipt APX-AAAAAA' && /^ApexVIP receipt APX-AAAAAA/.test(rm.text), rm.subject);
  ok('the receipt CSV is named for the booking', (rm.attachments || [])[0]?.filename === 'apexvip-receipt-APX-AAAAAA.csv', rm.attachments);
  ok('a late-cancel fee has a receipt too', (await send(as('acme'), { bookingId: 's-3' })).total === 97.5);
  ok('someone else\'s booking reads as unknown', await refused(send(as('acme'), { bookingId: 's-6' }), 'not-found'));
  ok('a missing booking reads as unknown', await refused(send(as('acme'), { bookingId: 'nope' }), 'not-found'));
  ok('a booking id with a path is refused', await refused(send(as('acme'), { bookingId: 'a/b' }), 'invalid-argument'));
  ok('an upcoming booking has no receipt yet', await refused(send(as('acme'), { bookingId: 's-4' }), 'failed-precondition'));

  // 4. Nothing to send
  const before = (await outbox()).length;
  ok('a month with nothing charged is refused', await refused(send(as('acme'), { month: '2026-10' }), 'failed-precondition'));
  ok('…and sends nothing', (await outbox()).length === before);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error(e);
}
console.log(failures ? `\n${failures} statement check(s) FAILED` : '\nall statement checks passed');
process.exit(failures ? 1 : 0);
