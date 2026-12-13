/**
 * Emulator integration test: the admin console's Add Driver (createDriverAccount).
 *
 *   1. Only a signed-in admin may add a driver; bad form input is refused
 *      with the reason.
 *   2. A new email gets a sign-in, a driver profile and a Drivers-list entry;
 *      the returned link lets the driver choose a password and sign in.
 *   3. Adding the same email again updates the details and sends nothing.
 *   4. An email with a client account is refused unless the team confirms;
 *      then it becomes a driver and keeps its password and balance.
 *   5. A team admin's email is never changed. A sign-in with no profile
 *      becomes a driver without asking.
 *   6. A sign-in nobody has used gets a fresh link; one in use never does.
 *   7. The `driver` sign-in claim (what lets a driver upload documents)
 *      follows users/{uid}.role, for drivers added before it existed too.
 *
 * Run:  npm run test:emulator:drivers   (from functions/)
 */
import admin from 'firebase-admin';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
const FUNCTIONS_ORIGIN = process.env.FUNCTIONS_EMULATOR_ORIGIN || 'http://127.0.0.1:5001';
const AUTH_ORIGIN = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;
admin.initializeApp({ projectId: 'demo-apexvip' });
const db = admin.firestore();
const auth = admin.auth();

let failed = false;
const check = (cond, msg) => { if (!cond) { failed = true; console.error('  ✗ ' + msg); } else { console.log('  ✓ ' + msg); } };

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
  const headers = { 'Content-Type': 'application/json' };
  if (uid) headers.Authorization = `Bearer ${emulatorToken(uid)}`;
  const res = await fetch(`${FUNCTIONS_ORIGIN}/demo-apexvip/us-central1/${name}`, {
    method: 'POST', headers, body: JSON.stringify({ data: data ?? {} }),
  });
  return { ok: res.ok, body: await res.json().catch(() => ({})) };
}
const add = (uid, data) => callRaw('createDriverAccount', uid, data);
const idt = (path, body) => fetch(`${AUTH_ORIGIN}/identitytoolkit.googleapis.com/v1/${path}?key=fake-api-key`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => ({})) }));

async function main() {
  // ── Setup: an admin, a client with a password and coins, a second admin ──
  await db.doc('users/admin1').set({ role: 'admin', name: 'Ops' });
  const client = await auth.createUser({ email: 'cara@example.com', password: 'client-pass-1', displayName: 'Cara Client' });
  await db.doc(`users/${client.uid}`).set({ role: 'client', name: 'Cara Client', email: 'cara@example.com', apexBalance: 40 });
  const boss = await auth.createUser({ email: 'boss@example.com', password: 'boss-pass-1' });
  await db.doc(`users/${boss.uid}`).set({ role: 'admin', name: 'Boss' });

  console.log('1. Only an admin may add a driver; bad input is refused');
  let r = await add(null, { name: 'Ana Silva', email: 'ana@example.com' });
  check(!r.ok && r.body.error?.status === 'UNAUTHENTICATED', 'signed out → refused');
  r = await add(client.uid, { name: 'Ana Silva', email: 'ana@example.com' });
  check(!r.ok && r.body.error?.status === 'PERMISSION_DENIED', 'a client → refused');
  r = await add('admin1', { name: 'Ana Silva', email: 'not-an-email' });
  check(!r.ok && r.body.error?.status === 'INVALID_ARGUMENT' && /doesn't look right/.test(r.body.error?.message), `bad email → "${r.body.error?.message}"`);
  r = await add('admin1', { email: 'ana@example.com' });
  check(!r.ok && /full name/.test(r.body.error?.message || ''), 'no name → asks for the full name');
  check(!(await auth.getUserByEmail('ana@example.com').catch(() => null)), 'nothing was created by a refused request');

  console.log('2. A new driver: sign-in, profile, Drivers list, password link');
  r = await add('admin1', { name: ' Ana  Silva ', email: 'Ana@Example.com', phone: '+44 7700 900123', vehicle: 'S-Class', reg: 'lb19 xyz' });
  check(r.ok, 'created: ' + JSON.stringify(r.body).slice(0, 200));
  const res = r.body.result || {};
  check(res.outcome === 'created', 'outcome is created');
  check(res.emailed === false, 'not emailed (no SendGrid here), so the admin page sends Firebase\'s email instead');
  check(res.hasPassword === false, 'no password yet');
  check(/mode=resetPassword/.test(res.setupLink || '') && /oobCode=/.test(res.setupLink || ''), 'a choose-a-password link is returned');
  check(decodeURIComponent(res.setupLink || '').includes('https://apexvip.uk/apexvip-driver.html'), 'the link leads back to the driver app');
  check(res.loginUrl === 'https://apexvip.uk/apexvip-driver.html', 'login URL returned');
  const ana = await auth.getUserByEmail('ana@example.com');
  check(ana.uid === res.uid && ana.displayName === 'Ana Silva', 'sign-in made with the tidied name');
  const anaUser = (await db.doc(`users/${ana.uid}`).get()).data() || {};
  check(anaUser.role === 'driver' && anaUser.name === 'Ana Silva' && anaUser.email === 'ana@example.com', 'users profile: driver, name, email');
  check(anaUser.phone === '+447700900123' && anaUser.vehicle === 'S-Class' && anaUser.reg === 'LB19 XYZ' && anaUser.market === 'london', 'users profile: phone, vehicle, plate, market');
  check(anaUser.addedBy === 'admin1' && anaUser.driverSince, 'users profile: who added them and when');
  const anaDriver = (await db.doc(`drivers/${ana.uid}`).get()).data() || {};
  check(anaDriver.role === 'driver' && anaDriver.status === 'offline' && anaDriver.name === 'Ana Silva', 'drivers entry: shows in the Drivers list, offline');
  check(anaDriver.vehicle === 'S-Class' && anaDriver.model === 'S-Class' && anaDriver.reg === 'LB19 XYZ', 'drivers entry: vehicle and plate');
  check(ana.customClaims?.driver === true, 'sign-in carries the driver claim (lets them upload documents)');
  const audit = await db.collection('audit_log').where('target', '==', ana.uid).get();
  check(audit.docs.some((d) => d.data().action === 'driver_added' && d.data().actorUid === 'admin1'), 'audit log records it');

  // The driver follows the link, chooses a password and signs in.
  const oobCode = new URL(res.setupLink).searchParams.get('oobCode');
  const reset = await idt('accounts:resetPassword', { oobCode, newPassword: 'driver-pass-1' });
  check(reset.ok, 'the link sets a password' + (reset.ok ? '' : ': ' + JSON.stringify(reset.body)));
  const signIn = await idt('accounts:signInWithPassword', { email: 'ana@example.com', password: 'driver-pass-1', returnSecureToken: true });
  check(signIn.ok && signIn.body.localId === ana.uid, 'the driver signs in with that password');

  console.log('3. Adding the same driver again updates the details, sends nothing');
  await db.doc(`drivers/${ana.uid}`).set({ status: 'online' }, { merge: true });
  const since = anaUser.driverSince;
  r = await add('admin1', { name: 'Ana Silva', email: 'ana@example.com', reg: 'LB70 ABC' });
  check(r.ok && r.body.result?.outcome === 'already' && r.body.result?.setupLink === null && r.body.result?.hasPassword === true, 'outcome already, no link, has a password');
  const ana2 = (await db.doc(`users/${ana.uid}`).get()).data() || {};
  const ana2d = (await db.doc(`drivers/${ana.uid}`).get()).data() || {};
  check(ana2.reg === 'LB70 ABC' && ana2d.reg === 'LB70 ABC' && ana2.vehicle === 'S-Class', 'new plate saved, vehicle kept');
  check(ana2d.status === 'online', 'their online status is left alone');
  check(ana2.driverSince?.isEqual?.(since), 'driverSince unchanged');
  const again = await idt('accounts:signInWithPassword', { email: 'ana@example.com', password: 'driver-pass-1', returnSecureToken: true });
  check(again.ok, 'their password still works');

  console.log('4. A client\'s email: refused unless confirmed, then converted');
  r = await add('admin1', { name: 'Cara Client', email: 'cara@example.com' });
  check(!r.ok && r.body.error?.status === 'ALREADY_EXISTS', 'refused with already-exists');
  check(r.body.error?.details?.existing === 'client' && r.body.error?.details?.name === 'Cara Client', 'says it is a client account, with the name');
  check((await db.doc(`users/${client.uid}`).get()).data()?.role === 'client', 'still a client');
  check(!(await db.doc(`drivers/${client.uid}`).get()).exists, 'not in the Drivers list');
  r = await add('admin1', { name: 'Cara Driver', email: 'cara@example.com', vehicle: 'V-Class', convertExisting: true });
  check(r.ok && r.body.result?.outcome === 'converted' && r.body.result?.setupLink === null && r.body.result?.hasPassword === true, 'converted, no link, keeps a password');
  const cara = (await db.doc(`users/${client.uid}`).get()).data() || {};
  check(cara.role === 'driver' && cara.apexBalance === 40 && cara.name === 'Cara Driver', 'now a driver; coin balance kept');
  check((await db.doc(`drivers/${client.uid}`).get()).data()?.status === 'offline', 'added to the Drivers list');
  check((await auth.getUser(client.uid)).customClaims?.driver === true, 'converted account gets the driver claim');
  const caraIn = await idt('accounts:signInWithPassword', { email: 'cara@example.com', password: 'client-pass-1', returnSecureToken: true });
  check(caraIn.ok, 'signs in with the password they already had');

  console.log('5. Admin emails are never changed; a sign-in with no profile is converted');
  r = await add('admin1', { name: 'Boss', email: 'boss@example.com', convertExisting: true });
  check(!r.ok && r.body.error?.status === 'FAILED_PRECONDITION' && /admin/.test(r.body.error?.message || ''), 'admin email refused even when confirmed');
  check((await db.doc(`users/${boss.uid}`).get()).data()?.role === 'admin', 'admin role untouched');
  check(!(await auth.getUser(boss.uid)).customClaims?.driver, 'admin gets no driver claim');
  check(!(await db.doc(`drivers/${boss.uid}`).get()).exists, 'admin not added to Drivers');
  // Made in the Firebase console with a password, but no profile yet.
  const consoleMade = await auth.createUser({ email: 'dev@example.com', password: 'console-pass-1' });
  r = await add('admin1', { name: 'Dev Console', email: 'dev@example.com' });
  check(r.ok && r.body.result?.outcome === 'converted' && r.body.result?.hasPassword === true && r.body.result?.setupLink === null, 'no profile, has a password → driver without asking, keeps the password, no link');
  check((await db.doc(`users/${consoleMade.uid}`).get()).data()?.role === 'driver', 'role driver');

  console.log('6. A sign-in nobody has used gets a fresh link (e.g. the last one expired)');
  // A request that stopped after making the sign-in: no profile, never used.
  const bare = await auth.createUser({ email: 'bare@example.com' });
  r = await add('admin1', { name: 'Ben Bare', email: 'bare@example.com' });
  check(r.ok && r.body.result?.outcome === 'created' && /oobCode=/.test(r.body.result?.setupLink || ''), 'unused sign-in with no profile → treated as new, link returned');
  check((await db.doc(`users/${bare.uid}`).get()).data()?.role === 'driver', 'role driver');
  r = await add('admin1', { name: 'Ben Bare', email: 'bare@example.com' });
  check(r.ok && r.body.result?.outcome === 'already' && /oobCode=/.test(r.body.result?.setupLink || ''), 'driver who never set a password → already, with a fresh link');
  const benCode = new URL(r.body.result.setupLink).searchParams.get('oobCode');
  check((await idt('accounts:resetPassword', { oobCode: benCode, newPassword: 'ben-pass-1' })).ok, 'the fresh link sets a password');
  r = await add('admin1', { name: 'Ben Bare', email: 'bare@example.com' });
  check(r.ok && r.body.result?.outcome === 'already' && r.body.result?.setupLink === null, 'once they have a password → no more links');

  console.log('7. syncDriverAccess keeps the driver claim in step with the profile');
  // A driver made before the claim existed (or by hand in the console).
  const legacy = await auth.createUser({ email: 'legacy@example.com', password: 'legacy-pass-1' });
  await db.doc(`users/${legacy.uid}`).set({ role: 'driver', name: 'Lee Legacy' });
  let sres = await callRaw('syncDriverAccess', legacy.uid, {});
  check(sres.ok && sres.body.result?.driver === true && sres.body.result?.changed === true, 'driver without the claim → granted');
  check((await auth.getUser(legacy.uid)).customClaims?.driver === true, 'claim is on the sign-in');
  sres = await callRaw('syncDriverAccess', legacy.uid, {});
  check(sres.ok && sres.body.result?.changed === false, 'second call changes nothing');
  sres = await callRaw('syncDriverAccess', boss.uid, {});
  check(sres.ok && sres.body.result?.driver === false && !(await auth.getUser(boss.uid)).customClaims?.driver, 'an admin calling it gets no driver claim');
  // A driver demoted back to client loses the claim; other claims stay.
  await auth.setCustomUserClaims(legacy.uid, { driver: true, beta: true });
  await db.doc(`users/${legacy.uid}`).set({ role: 'client' }, { merge: true });
  sres = await callRaw('syncDriverAccess', legacy.uid, {});
  const after = (await auth.getUser(legacy.uid)).customClaims || {};
  check(sres.ok && sres.body.result?.driver === false && sres.body.result?.changed === true && !after.driver && after.beta === true, 'demoted → claim removed, other claims kept');
  sres = await callRaw('syncDriverAccess', null, {});
  check(!sres.ok && sres.body.error?.status === 'UNAUTHENTICATED', 'signed out → refused');

  if (failed) { console.error('\nFAILED'); process.exit(1); }
  console.log('\nAll driver-account checks passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
