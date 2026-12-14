/**
 * Emulator test: the Jobs → Available list only shows jobs a driver can take.
 *
 * Runs the real sweepOpenJobs (compiled lib/index.js, called directly) against
 * the Firestore emulator with open jobs that are past their pickup time, whose
 * booking was completed, deleted or assigned, or with no date and offered over
 * 12 hours ago, next to ones still on offer and a job a driver has claimed.
 * The booking trigger's part (closing a job when its booking is assigned or
 * deleted) is covered in dispatch.emulator.mjs.
 *
 * Run:  npm run test:emulator:openjobs   (from functions/)
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
process.env.GCLOUD_PROJECT ||= 'demo-apexvip';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
const admin = require('firebase-admin');
const fns = require('../lib/index.js');
const db = admin.firestore();
let failures = 0;
const ok = (n, c, x) => { if (c) console.log('ok  –', n); else { failures++; console.log('FAIL–', n, x !== undefined ? JSON.stringify(x) : ''); } };
const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const ts = (msAgo) => admin.firestore.Timestamp.fromMillis(Date.now() - msAgo);

const cases = {
  past:      { booking: { status: 'confirmed', date: day(-1), time: '10:00', pickup: 'Mayfair' }, job: { date: day(-1), time: '10:00' }, want: ['closed', 'pickup time passed'] },
  tomorrow:  { booking: { status: 'confirmed', date: day(1), time: '17:00', pickup: 'Mayfair' }, job: { date: day(1), time: '17:00' }, want: ['open'] },
  gone:      { booking: null, job: { date: day(1), time: '09:00' }, want: ['closed', 'booking deleted'] },
  done:      { booking: { status: 'completed', date: day(1), time: '09:00', pickup: 'Mayfair' }, job: {}, want: ['closed', 'booking completed'] },
  undatedOld:{ booking: { status: 'confirmed', pickup: 'Furzedown' }, job: { time: 'Now', createdAt: ts(13 * 3600000) }, want: ['closed', 'no pickup date, offered over 12 hours ago'] },
  undatedNew:{ booking: { status: 'confirmed', pickup: 'Furzedown' }, job: { time: 'Now', createdAt: ts(3600000) }, want: ['open'] },
  assigned:  { booking: { status: 'confirmed', driverId: 'd9', date: day(1), time: '09:00', pickup: 'Mayfair' }, job: {}, want: ['closed', 'driver assigned'] },
};
for (const [id, c] of Object.entries(cases)) {
  if (c.booking) await db.doc(`bookings/${id}`).set(c.booking);
  await db.doc(`open_jobs/${id}`).set({ status: 'open', market: 'london', bookingDocId: id, pickup: 'x', pay: 100, createdAt: admin.firestore.FieldValue.serverTimestamp(), ...c.job });
}
// A claimed job in the past is a driver's — never touched.
await db.doc('bookings/claimed').set({ status: 'accepted', driverId: 'd1', date: day(-2), time: '09:00' });
await db.doc('open_jobs/claimed').set({ status: 'claimed', driverId: 'd1', bookingDocId: 'claimed', date: day(-2), time: '09:00' });

ok('sweepOpenJobs is exported and runnable', typeof fns.sweepOpenJobs?.run === 'function', Object.keys(fns.sweepOpenJobs || {}));
await fns.sweepOpenJobs.run({ scheduleTime: new Date().toISOString() });

for (const [id, c] of Object.entries(cases)) {
  const d = (await db.doc(`open_jobs/${id}`).get()).data();
  ok(`${id}: ${c.want.join(' · ')}`, d.status === c.want[0] && (c.want[0] !== 'closed' || (d.closedReason === c.want[1] && d.closedAt)), d);
}
const cl = (await db.doc('open_jobs/claimed').get()).data();
ok('claimed job untouched', cl.status === 'claimed' && !cl.closedReason, cl);

// Running again changes nothing.
await fns.sweepOpenJobs.run({ scheduleTime: new Date().toISOString() });
ok('second run: still open ones stay open', (await db.doc('open_jobs/tomorrow').get()).data().status === 'open');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
