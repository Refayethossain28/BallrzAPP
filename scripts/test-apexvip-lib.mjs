#!/usr/bin/env node
/**
 * Unit tests for apexvip-lib.js (ApexLib) — the hotel-rate estimate engine
 * extracted from the client app. Loaded in a vm sandbox (repo is type:module).
 * Run: node scripts/test-apexvip-lib.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = { module: { exports: {} } };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(ROOT, 'apexvip-lib.js'), 'utf8'), sandbox, { filename: 'apexvip-lib.js' });
const Lib = sandbox.module.exports;

const ritz = { name: 'The Ritz London', base: 780 };
let passed = 0; const tests = [];
const test = (n, f) => tests.push([n, f]);

test('seed01 is deterministic and in [0,1)', () => {
  assert.equal(Lib.seed01('abc'), Lib.seed01('abc'));
  const v = Lib.seed01('The Ritz London2026-07-03');
  assert.ok(v >= 0 && v < 1);
});

test('hotelRateKey composes the stay key', () => {
  assert.equal(Lib.hotelRateKey('X', '2026-07-03', 2, 2), 'X|2026-07-03|2|2');
});

test('estimateHotelRate is deterministic for the same stay', () => {
  // fetchedAt is a wall-clock stamp — two calls can straddle a millisecond
  // boundary (this exact flake failed CI), so compare everything except it.
  const strip = ({ fetchedAt, ...rest }) => rest;
  assert.deepEqual(strip(Lib.estimateHotelRate(ritz, '2026-07-03', 2, 2)),
                   strip(Lib.estimateHotelRate(ritz, '2026-07-03', 2, 2)));
});

test('estimateHotelRate: weekend >= midweek; rounds to £5; total ≈ nightly×nights', () => {
  const fri = Lib.estimateHotelRate(ritz, '2026-07-03', 2, 2); // Fri/Sat
  const tue = Lib.estimateHotelRate(ritz, '2026-07-07', 2, 2); // Tue/Wed
  assert.ok(fri.nightly >= tue.nightly);
  assert.equal(fri.nightly % 5, 0);
  assert.equal(fri.total % 5, 0);
  assert.ok(Math.abs(fri.total - fri.nightly * fri.nights) <= 5 * fri.nights);
});

test('estimateHotelRate: occupancy & length-of-stay shape the quote', () => {
  const r = Lib.estimateHotelRate(ritz, '2026-07-03', 7, 4);
  assert.equal(r.nights, 7);
  assert.equal(r.guests, 4);
  assert.equal(r.currency, 'GBP');
  assert.equal(r.available, true);
});

// Objects from the vm sandbox have another realm's prototypes: compare as JSON.
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

test('leadNextDue waits 3, 4 then 7 days, then stops', () => {
  assert.equal(Lib.leadNextDue(1, '2027-01-04'), '2027-01-07'); // Mon → Thu
  assert.equal(Lib.leadNextDue(2, '2027-01-07'), '2027-01-11'); // Thu → Mon
  assert.equal(Lib.leadNextDue(3, '2027-01-11'), '2027-01-18');
  assert.equal(Lib.leadNextDue(4, '2027-01-18'), '');
});

test('leadNextDue moves weekends to Monday', () => {
  assert.equal(Lib.leadNextDue(1, '2027-01-06'), '2027-01-11'); // Wed + 3 = Sat
  assert.equal(Lib.leadNextDue(1, '2027-01-07'), '2027-01-11'); // Thu + 3 = Sun
});

test('leadsDue lists open leads only, soonest first, and flags overdue', () => {
  const due = Lib.leadsDue([
    { id: 'later', nextDue: '2027-01-09' },
    { id: 'today', nextDue: '2027-01-05', stage: 'proposal' },
    { id: 'late', nextDue: '2027-01-01', stage: 'contacted' },
    { id: 'none' },
    { id: 'won', nextDue: '2027-01-01', stage: 'won' },
    { id: 'lost', nextDue: '2027-01-01', stage: 'lost' },
    { id: 'out', nextDue: '2027-01-01', optOut: true },
  ], '2027-01-05');
  same(due.map((d) => [d.lead.id, d.overdue]), [['late', true], ['today', false], ['later', false]]);
});

test('leadLogPatch: first email moves a lead to contacted and sets the next date', () => {
  const p = Lib.leadLogPatch({ stage: 'lead' }, 'email', ' hi ', '2027-01-04', 1);
  same(p, { log: [{ k: 'email', t: 'hi', at: 1 }], stage: 'contacted', nextDue: '2027-01-07' });
});

test('leadLogPatch: a note changes neither stage nor date', () => {
  same(Lib.leadLogPatch({ stage: 'lead' }, 'note', 'x', '2027-01-04', 1), { log: [{ k: 'note', t: 'x', at: 1 }] });
});

test('leadLogPatch: later stages keep their own stage and date', () => {
  const p = Lib.leadLogPatch({ stage: 'proposal', nextDue: '2027-02-01' }, 'call', '', '2027-01-04', 1);
  same(Object.keys(p), ['log']);
});

test('leadLogPatch refuses outreach to an opted-out lead but allows a note', () => {
  assert.equal(Lib.leadLogPatch({ optOut: true }, 'email', '', '2027-01-04', 1), null);
  assert.equal(Lib.leadLogPatch({ optOut: true }, 'call', '', '2027-01-04', 1), null);
  assert.ok(Lib.leadLogPatch({ optOut: true }, 'note', 'x', '2027-01-04', 1));
});

test('leadDuplicate ignores case, blanks and the lead itself', () => {
  const leads = [{ id: 'a', email: 'Pat@Example.com' }, { id: 'b', email: '' }];
  assert.equal(Lib.leadDuplicate(leads, ' pat@example.com ').id, 'a');
  assert.equal(Lib.leadDuplicate(leads, 'pat@example.com', 'a'), null);
  assert.equal(Lib.leadDuplicate(leads, ''), null);
});

console.log('── apexvip-lib unit tests ──');
let failed = 0;
for (const [n, f] of tests) {
  try { f(); passed++; console.log('  ✓ ' + n); }
  catch (e) { failed++; console.log('  ✗ ' + n + '\n      ' + (e && e.message)); }
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
