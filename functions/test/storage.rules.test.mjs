/**
 * Storage security-rules tests (storage.rules) against the emulator: who may
 * upload driver documents. Run:  npm run test:rules:storage
 */
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';

let env;
const as = (uid, claims) => (uid ? env.authenticatedContext(uid, claims) : env.unauthenticatedContext()).storage();
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const put = (st, path, data = jpeg, contentType = 'image/jpeg') => st.ref(path).put(data, { contentType });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-apexvip',
    storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearStorage(); });

test('a driver uploads documents and in-car photos into their own folder', async () => {
  const st = as('d1', { driver: true });
  await assertSucceeds(put(st, 'driver-docs/d1/licence/1_IMG_4700.jpeg'));
  await assertSucceeds(put(st, 'driver-docs/d1/dbs/2_dbs.pdf', new Uint8Array([37, 80, 68, 70]), 'application/pdf'));
  await assertSucceeds(put(st, 'driver-docs/d1/licence/3_IMG.heic', jpeg, 'image/heic'));
  await assertSucceeds(put(st, 'driver-docs/d1/interior/job1-4.jpg'));
  // …and can read them back (the app saves the download link for the team).
  await assertSucceeds(st.ref('driver-docs/d1/licence/1_IMG_4700.jpeg').getDownloadURL());
});

test('without the driver claim, an upload is refused (clients, unconverted accounts)', async () => {
  await assertFails(put(as('d1'), 'driver-docs/d1/licence/1.jpeg'));
  await assertFails(put(as('d1', { driver: false }), 'driver-docs/d1/licence/1.jpeg'));
  await assertFails(put(as(null), 'driver-docs/d1/licence/1.jpeg'));
});

test("nobody uploads into or reads another driver's folder", async () => {
  await assertSucceeds(put(as('d1', { driver: true }), 'driver-docs/d1/licence/1.jpeg'));
  await assertFails(put(as('d2', { driver: true }), 'driver-docs/d1/licence/2.jpeg'));
  await assertFails(as('d2', { driver: true }).ref('driver-docs/d1/licence/1.jpeg').getDownloadURL());
  await assertFails(as(null).ref('driver-docs/d1/licence/1.jpeg').getDownloadURL());
  await assertSucceeds(as('ops', { admin: true }).ref('driver-docs/d1/licence/1.jpeg').getDownloadURL());
});

test('only images and PDFs under 10 MB; files are never replaced or deleted', async () => {
  const st = as('d1', { driver: true });
  await assertFails(put(st, 'driver-docs/d1/licence/x.html', new Uint8Array([60, 104]), 'text/html'));
  await assertFails(put(st, 'driver-docs/d1/licence/x.bin', jpeg, 'application/octet-stream'));
  await assertFails(put(st, 'driver-docs/d1/licence/big.jpeg', new Uint8Array(10 * 1024 * 1024 + 1)));
  await assertSucceeds(put(st, 'driver-docs/d1/licence/ok.jpeg'));
  await assertFails(put(st, 'driver-docs/d1/licence/ok.jpeg'));
  await assertFails(st.ref('driver-docs/d1/licence/ok.jpeg').delete());
});

test('paths outside the allowed ones stay closed', async () => {
  await assertFails(put(as('d1', { driver: true }), 'driver-docs/d1/flat.jpeg'));
  await assertFails(put(as('d1', { driver: true }), 'elsewhere/d1/x.jpeg'));
});
