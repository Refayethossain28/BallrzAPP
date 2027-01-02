#!/usr/bin/env node
/* Unit tests for Wisp (wisp/engine.js), the Wi-Fi motion sensor: the serial
 * line format, the presence / movement / breathing detector, calibration, the
 * sample-room radio model that feeds it, and the event rules behind the log.
 * The detector never sees the scene's ground truth, only CSI amplitudes.
 *
 * Run: node scripts/test-wisp-logic.mjs
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = { module: { exports: {} } };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(ROOT, 'wisp/engine.js'), 'utf8'), sandbox, { filename: 'wisp/engine.js' });
const E = sandbox.module.exports;
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };
const DT = 1000 / E.RATE;
function run(scene, from, to, d = E.createDetector({ floor: E.SAMPLE_FLOOR }), each) {
  for (let t = from; t <= to; t += DT) {
    E.push(d, E.frameAt(scene, t, Math.round(t / DT) + 100000));
    if (each) each(t, E.summarize(d));
  }
  return d;
}

console.log('Wisp');

test('a frame survives the trip over the wire', () => {
  const f = E.frameAt('walk', 1000, 25);
  const back = E.parseLine(E.formatLine(f) + '\r');
  assert.equal(back.seq, 25); assert.equal(back.t, 1000); assert.equal(back.amp.length, 52);
  f.amp.forEach((v, i) => assert.ok(Math.abs(v - back.amp[i]) <= 1 / 32 + 1e-9));
});

test('broken lines are ignored, never guessed at', () => {
  const good = E.formatLine(E.frameAt('empty', 0, 1));
  for (const bad of ['', 'ets Jul 29 2019 12:21:46', good.slice(5), good.slice(0, -4), good.replace('CSI', 'CSX'),
    'CSI,1,2,-40,' + 'zz'.repeat(78), 'CSI,1,2,-40,' + '0'.repeat(156), null, undefined]) {
    assert.equal(E.parseLine(bad), null);
  }
});

test('serial chunks are re-joined and a runaway tail is dropped', () => {
  const a = E.splitLines('', 'one\ntw');
  same(a, { lines: ['one'], tail: 'tw' });
  same(E.splitLines(a.tail, 'o\n'), { lines: ['two'], tail: '' });
  assert.equal(E.splitLines('', 'x'.repeat(5000)).tail, '');
});

test('the sample room is deterministic', () => same(E.frameAt('multi', 4321, 7), E.frameAt('multi', 4321, 7)));

test('an empty room stays empty for two minutes', () => {
  run('empty', 0, 120000, undefined, (t, s) => assert.equal(s.present, false, 'false alarm at ' + t));
});

for (const scene of ['walk', 'multi']) {
  test(scene + ': movement is seen within 2 s and holds', () => {
    let moving = 0, n = 0;
    run(scene, 0, 60000, undefined, (t, s) => { if (t > 2000) { n++; moving += s.moving; assert.ok(s.present); } });
    assert.ok(moving / n > 0.95, 'moving ' + (moving / n));
  });
}

for (const [scene, rpm] of [['vitals', 15], ['sleep', 12]]) {
  test(scene + ': breathing is recovered from the radio alone', () => {
    const s = E.summarize(run(scene, 0, 30000));
    assert.equal(s.state, 'still');
    assert.ok(Math.abs(s.breath - rpm) <= 1, 'got ' + s.breath);
  });
}

test('a sudden stop is flagged after the fall, not before', () => {
  let at = null;
  run('fall', -8000, 20000, undefined, (t, s) => { if (s.stopped && at == null) at = t; });
  assert.ok(at > E.FALL_AT + 4000 && at < E.FALL_AT + 9000, 'flagged at ' + at);
});

test('someone leaving is noticed once the hold runs out', () => {
  const d = run('walk', 0, 10000);
  run('empty', 10000 + DT, 22000, d); assert.equal(E.summarize(d).present, true);
  run('empty', 22000 + DT, 45000, d); assert.equal(E.summarize(d).state, 'empty');
});

test('calibration learns a noisier room, then still sees movement', () => {
  const d = E.createDetector();
  const noisy = (scene, t) => {
    const f = E.frameAt(scene, t, Math.round(t / DT));
    f.amp = f.amp.map((v, k) => v * (1 + 0.05 * Math.sin(k * 12.9 + t * 78.2)));
    return f;
  };
  let t = 0;
  for (; t < 5000; t += DT) E.push(d, noisy('empty', t));
  const before = d.floor;
  E.startCalibration(d, 8000);
  assert.equal(E.summarize(d).state, 'calibrating');
  for (; t < 20000; t += DT) E.push(d, noisy('empty', t));
  assert.ok(d.calibrated && d.floor > before);
  assert.equal(E.summarize(d).state, 'empty');
  for (; t < 24000; t += DT) E.push(d, noisy('walk', t));
  assert.equal(E.summarize(d).state, 'moving');
});

test('a rebooted board starts over but keeps its calibration', () => {
  const d = E.createDetector({ floor: 0.03 });
  run('walk', 50000, 55000, d);
  E.push(d, E.frameAt('empty', 10, 0));
  assert.equal(d.frames.length, 1); assert.equal(d.floor, 0.03); assert.equal(E.summarize(d).state, 'waiting');
});

test('events: enter, leave, and the alarm only when away', () => {
  const empty = { state: 'empty' }, moving = { state: 'moving', present: true, moving: true }, still = { state: 'still', present: true };
  const kinds = (...a) => E.diffEvents(...a).map((e) => e.kind);
  same(kinds(empty, moving, false), ['enter']);
  same(kinds(empty, moving, true), ['alarm']);
  same(kinds(still, moving, true), ['alarm']);
  same(kinds(moving, moving, true), []);
  same(kinds(still, empty, false), ['leave']);
  same(kinds(null, { state: 'calibrating' }, true), []);
});

test('bodies stay inside the room and above the floor', () => {
  for (const { id } of E.SCENES) for (let t = 0; t < 60000; t += 130) {
    for (const p of E.peopleAt(id, t)) for (const [x, y, z] of E.skeleton(p)) {
      assert.ok(Math.abs(x) <= 3 && z >= 0 && z <= 5 && y >= 0 && y < 2, id + ' ' + t + ' ' + [x, y, z]);
    }
  }
});

console.log(passed + ' passed');
