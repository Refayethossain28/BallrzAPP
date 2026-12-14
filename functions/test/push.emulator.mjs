/**
 * Emulator integration test: driver job alerts.
 *
 * Runs inside the Firebase emulator (Firestore + Functions) so the real
 * alertDriversNewJob / alertDriverAssignedJob triggers fire. There's no FCM
 * emulator: with PUSH_TEST_OUTBOX=1 the functions write each push to
 * push_outbox instead of sending it, and this test reads them back.
 *
 *   1. A new open job alerts the drivers in its market who could take it and
 *      have a device registered: online, or offline and approved. Not a
 *      driver on a trip, off the road, or not yet approved.
 *   2. A claim alerts no one; putting the job back on offer alerts again; an
 *      edit to a job already on offer doesn't.
 *   3. A booking dispatched by onBookingCreated alerts the same drivers.
 *   4. In quiet hours a new job alerts online drivers only.
 *   5. A job the team assigns by hand alerts that driver alone, online or not,
 *      quiet hours or not; a driver's own claim alerts no one.
 *
 * Run:  npm run test:emulator   (from functions/)
 */
import admin from 'firebase-admin';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
admin.initializeApp({ projectId: 'demo-apexvip' });
const db = admin.firestore();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = false;
const check = (cond, msg) => { if (!cond) { failed = true; console.error('  ✗ ' + msg); } else { console.log('  ✓ ' + msg); } };
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** Pushes recorded for one job, after they stop arriving (or `quietMs` of none). */
async function pushesFor(jobId, { expect = 1, quietMs = 2500 } = {}) {
  let last = -1, stableSince = Date.now();
  for (let i = 0; i < 80; i++) {
    const snap = await db.collection('push_outbox').where('data.jobId', '==', jobId).get();
    if (snap.size !== last) { last = snap.size; stableSince = Date.now(); }
    else if (snap.size >= expect && Date.now() - stableSince > 1000) return snap.docs.map((d) => d.data());
    else if (expect === 0 && Date.now() - stableSince > quietMs) return snap.docs.map((d) => d.data());
    await sleep(250);
  }
  const snap = await db.collection('push_outbox').where('data.jobId', '==', jobId).get();
  return snap.docs.map((d) => d.data());
}

const DRIVER_URL = 'https://apexvip.uk/apexvip-driver.html';
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

async function main() {
  console.log('→ seeding drivers and their devices…');
  const drivers = {
    'push-london': { status: 'online', market: 'london' },
    'push-nomarket': { status: 'online' },
    'push-offline': { status: 'offline', market: 'london' }, // not approved yet
    'push-offline-ok': { status: 'offline', market: 'london', compliance: { compliant: true } },
    'push-offline-expired': { status: 'offline', market: 'london', compliance: { compliant: false } },
    'push-ontrip': { status: 'ontrip', market: 'london', compliance: { compliant: true } },
    'push-dubai': { status: 'online', market: 'dubai' },
    'push-expired': { status: 'online', market: 'london', compliance: { compliant: false } },
    'push-nodevice': { status: 'online', market: 'london' },
  };
  for (const [id, d] of Object.entries(drivers)) {
    await db.doc(`drivers/${id}`).set({ name: id, ...d });
    if (id !== 'push-nodevice') await db.doc(`fcm_tokens/${id}`).set({ tokens: [`tok-${id}`], role: 'driver' });
  }
  const alerted = ['push-london', 'push-nomarket', 'push-offline-ok'];
  // Quiet hours off (the same start and end), so the time the test runs at
  // doesn't matter; section 4 turns them on around now.
  await db.doc('settings/dispatch').set({ quietHours: { start: '00:00', end: '00:00' } }, { merge: true });

  // 1) A new open job, as the admin console's Broadcast writes it.
  console.log('→ a job goes on offer…');
  const job = {
    status: 'open', market: 'london', bookingDocId: 'push-job-1', bookingRef: 'APX-PUSH',
    serviceLabel: 'Airport Transfer', pickup: 'Heathrow Terminal 5, Hounslow', dropoff: 'The Connaught, Mayfair',
    date: '2026-12-15', time: '09:30', pay: 96, currency: 'GBP',
  };
  await db.doc('open_jobs/push-job-1').set(job);
  let got = await pushesFor('push-job-1', { expect: alerted.length });
  check(same(got.map((p) => p.uid), alerted), `alerts exactly the London drivers who could take it, online or offline (got ${got.map((p) => p.uid).join(', ') || 'none'})`);
  const p = got[0] || {};
  check(p.title === 'New job · £96', `title "${p.title}"`);
  check(p.body === 'Airport Transfer · Heathrow Terminal 5 → The Connaught · 15 Dec, 09:30', `body "${p.body}"`);
  check(p.link === DRIVER_URL, `a browser opens the driver app (got ${p.link})`);
  check(p.data && p.data.kind === 'new_job' && p.data.screen === 'home', 'data says new_job, open Home where the offer rings');
  check(same(p.tokens || [], [`tok-${p.uid}`]), 'sent to that driver\'s own device');

  // 2) Claimed: no alert. Back on offer: alert again. Edited while open: none.
  console.log('→ claimed, put back on offer, then edited…');
  await db.doc('open_jobs/push-job-1').update({ status: 'claimed', driverId: 'push-london' });
  got = await pushesFor('push-job-1', { expect: 0 });
  check(got.length === alerted.length, `a claim alerts no one (${got.length} pushes in all)`);
  await db.doc('open_jobs/push-job-1').update({ status: 'open', driverId: '' });
  got = await pushesFor('push-job-1', { expect: alerted.length * 2 });
  check(got.length === alerted.length * 2, `back on offer alerts the drivers again (${got.length} pushes in all)`);
  await db.doc('open_jobs/push-job-1').update({ notes: 'Meet at arrivals' });
  got = await pushesFor('push-job-1', { expect: 0 });
  check(got.length === alerted.length * 2, `an edit to a job on offer alerts no one (${got.length} pushes in all)`);

  // 3) The client books; onBookingCreated dispatches; the drivers hear of it.
  console.log('→ a client booking is dispatched…');
  const booking = await db.collection('bookings').add({
    ref: 'APX-PUSH2', status: 'confirmed', location: 'london', clientId: 'push-client', clientName: 'Push Client',
    serviceType: 'airport', serviceLabel: 'Airport Transfer', pickup: 'Mayfair', dropoff: 'Heathrow T5',
    date: tomorrow, time: '07:00', vehicle: 'Mercedes S-Class', baseFare: 200, price: 200,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  got = await pushesFor(booking.id, { expect: alerted.length });
  check(same(got.map((x) => x.uid), alerted), `a dispatched booking alerts the same drivers (got ${got.map((x) => x.uid).join(', ') || 'none'})`);
  check((got[0] || {}).title === 'New job · £160', `pay is the driver's share (got "${(got[0] || {}).title}")`);

  // 4) Quiet hours around now, London time: offline drivers are left alone.
  console.log('→ quiet hours: a job goes on offer overnight…');
  const london = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date());
  const nowMin = Number(london.find((x) => x.type === 'hour').value) * 60 + Number(london.find((x) => x.type === 'minute').value);
  const hhmm = (m) => { const x = ((m % 1440) + 1440) % 1440; return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
  await db.doc('settings/dispatch').set({ quietHours: { start: hhmm(nowMin - 60), end: hhmm(nowMin + 60) } }, { merge: true });
  await db.doc('open_jobs/push-job-quiet').set({ ...job, bookingDocId: 'push-job-quiet' });
  got = await pushesFor('push-job-quiet', { expect: 2 });
  check(same(got.map((x) => x.uid), ['push-london', 'push-nomarket']),
    `in quiet hours only the online drivers hear (got ${got.map((x) => x.uid).join(', ') || 'none'})`);

  // 5) Assigned by hand: that driver only, even offline, even in quiet hours.
  //    A driver's own claim: none.
  console.log('→ the team assigns a job by hand (still quiet hours)…');
  const assigned = await db.collection('jobs').add({
    driverId: 'push-offline', status: 'pending', serviceLabel: 'Hourly Hire', pickup: 'Claridge\'s, Brook Street',
    dropoff: '', date: '2026-12-20', time: '18:00', pay: 120, market: 'london',
  });
  got = await pushesFor(assigned.id, { expect: 1 });
  check(same(got.map((x) => x.uid), ['push-offline']), `alerts the assigned driver alone (got ${got.map((x) => x.uid).join(', ') || 'none'})`);
  check((got[0] || {}).title === 'Job assigned to you · £120', `title "${(got[0] || {}).title}"`);
  check((got[0] || {}).body === 'Hourly Hire · Claridge\'s · 20 Dec, 18:00. Open the app to accept it.', `body "${(got[0] || {}).body}"`);
  check((got[0] || {}).data?.kind === 'job_assigned' && (got[0] || {}).data?.screen === 'jobs', 'data says job_assigned, open Jobs');
  const claimed = await db.collection('jobs').add({ driverId: 'push-london', status: 'accepted', pay: 96 });
  got = await pushesFor(claimed.id, { expect: 0 });
  check(got.length === 0, `a driver's own claim alerts no one (got ${got.length})`);

  if (failed) { console.error('\nDriver push test FAILED'); process.exit(1); }
  console.log('\nDriver push test passed');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
