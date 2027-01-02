#!/usr/bin/env node
/**
 * Unit tests for cornerman/engine.js — the boxing coach's rules: punch and
 * defence detection, form faults, drill scheduling and judging, scoring, the
 * daily plan and progress. The detector is driven by the engine's own 3D
 * figure, in both stances, at several frame rates and with jitter added. That
 * proves the logic, not its accuracy on real camera footage.
 * Run: node scripts/test-cornerman-logic.mjs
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
vm.runInContext(readFileSync(join(ROOT, 'cornerman', 'engine.js'), 'utf8'), sandbox, { filename: 'cornerman/engine.js' });
const E = sandbox.module.exports;
sandbox.module = { exports: {} };
vm.runInContext(readFileSync(join(ROOT, 'cornerman', 'motion.js'), 'utf8'), sandbox, { filename: 'cornerman/motion.js' });
const M = sandbox.module.exports;
const bin = readFileSync(join(ROOT, 'cornerman', 'fighter.bin'));
const RIG = JSON.parse(bin.subarray(4, 4 + bin.readUInt32LE(0)).toString());
const NOW = Date.UTC(2026, 7, 14, 12, 0, 0);

const tests = []; const test = (n, f) => tests.push([n, f]);
const deepEq = (a, b, m) => assert.equal(JSON.stringify(a), JSON.stringify(b), m);

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
/** Run a combo through the tracker; `edit` may alter each frame's landmarks. */
function run(moves, { stance = 'orthodox', fps = 30, noise = 0, edit, lead = 1000, tail = 900, gap = 250 } = {}) {
  const tr = E.createTracker({ stance }), events = [], total = lead + E.comboMs(moves, gap) + tail;
  for (let t = 0; t <= total; t += 1000 / fps) {
    let lm = E.comboPose(moves, t - lead, stance, gap).lm;
    if (t < lead) lm = E.figure(E.GUARD, stance);
    lm = lm.map((p) => ({ x: p.x + rnd() * noise, y: p.y + rnd() * noise, z: p.z + rnd() * noise, visibility: p.visibility }));
    if (edit) edit(lm, t);
    events.push(...tr.push(t, lm));
  }
  return { events, stats: tr.stats, codes: events.filter((e) => e.type !== 'fault').map((e) => e.code), faults: events.filter((e) => e.type === 'fault').map((e) => e.id) };
}

const PUNCHES = ['1', '2', '3', '4', '5', '6', '1b', '2b'];
for (const stance of ['orthodox', 'southpaw']) {
  for (const fps of [20, 30, 60]) {
    test(`each punch is recognised once: ${stance} at ${fps}fps`, () => {
      for (const p of PUNCHES) deepEq(run([p], { stance, fps }).codes, [p], `punch ${p}`);
    });
  }
  test(`slips and ducks are recognised: ${stance}`, () => {
    for (const d of ['SL', 'SR', 'D']) deepEq(run([d], { stance }).codes, [d]);
  });
}
test('every combination in the book is read back in order', () => {
  for (const c of E.COMBOS) deepEq(run(c.moves).codes, c.moves, c.moves.join('-'));
});
test('detection survives 2cm of landmark jitter', () => {
  let ok = 0, n = 0;
  for (let i = 0; i < 10; i++) for (const p of PUNCHES) { n++; if (JSON.stringify(run([p], { noise: 0.02 }).codes) === JSON.stringify([p])) ok++; }
  assert.ok(ok / n > 0.9, `${ok}/${n}`);
});
test('a clean figure earns no faults and top marks', () => {
  for (const p of PUNCHES) { const r = run([p]); deepEq(r.faults, [], p); assert.equal(r.stats.punches[0].score, 100); }
});
test('clean combinations earn no faults either, at any gap or frame rate', () => {
  for (const c of E.COMBOS) for (const fps of [15, 20, 30, 60]) for (const gap of [150, 250]) {
    const r = run(c.moves, { fps, gap }); deepEq([r.codes, r.faults], [c.moves, []], `${c.moves.join('-')} ${fps}fps gap ${gap}`);
  }
});
test('a stalled frame or a slow phone does not invent faults', () => {
  for (const c of E.COMBOS) for (let skip = 1100; skip < 2600; skip += 150) {
    const tr = E.createTracker({ stance: 'orthodox' }), bad = [];
    for (let t = 0; t < 1000 + E.comboMs(c.moves, 150) + 900; t += 33) {
      if (t > skip && t < skip + 250) continue;
      bad.push(...tr.push(t, E.comboPose(c.moves, t - 1000, 'orthodox', 150).lm).filter((e) => e.type === 'fault' && e.id !== 'slowReturn'));
    }
    deepEq(bad.map((e) => e.id), [], `${c.moves.join('-')} stall at ${skip}`);
  }
  for (const p of PUNCHES) assert.ok(!run([p], { fps: 10 }).faults.includes('short'));
});
test('standing in guard, and dropping or raising the hands, is not punching', () => {
  deepEq(run(['guard', 'guard', 'guard']).codes, []);
  const r = run(['guard', 'guard'], { edit: (lm, t) => { // hands swing to the hips and back up in 200ms
    const k = Math.max(0, Math.min(1, (t - 1500) / 200)) - Math.max(0, Math.min(1, (t - 2600) / 200));
    for (const [w, e, s] of [[15, 13, 11], [16, 14, 12]]) { lm[w].y += k * (0.02 - lm[w].y); lm[w].z += k * (lm[s].z - lm[w].z); lm[e].y = (lm[w].y + lm[s].y) / 2; }
  } });
  deepEq(r.codes, []); assert.ok(r.faults.includes('guardLow'));
});
const hold = (moves, edit) => run(moves, { edit }).faults;
test('stance faults are caught when held', () => {
  const g = ['guard', 'guard'];
  assert.ok(hold(g, (lm) => { lm[27].x = 0.03; lm[28].x = -0.03; lm[27].z = lm[28].z = 0; }).includes('narrow'));
  assert.ok(hold(g, (lm) => { lm[27].x = -0.2; lm[28].x = 0.2; }).includes('crossed'));
  assert.ok(hold(g, (lm) => { lm[27].z = -0.8; lm[28].z = 0.5; }).includes('wide'));
  assert.ok(hold(g, (lm) => { lm[11].z = lm[12].z = 0; lm[27].z = lm[28].z = 0; lm[27].x = 0.25; lm[28].x = -0.25; }).includes('square'));
  assert.ok(hold(g, (lm) => { for (const [h, k, a] of [[23, 25, 27], [24, 26, 28]]) for (const c of 'xyz') lm[k][c] = (lm[h][c] + lm[a][c]) / 2; }).includes('tall'));
});
test('punch faults: free hand drops, arm punch, slow return', () => {
  assert.ok(hold(['1'], (lm) => { lm[16].y = -0.3; }).includes('otherHand'));
  assert.ok(hold(['2'], (lm) => { const g = E.figure(E.GUARD, 'orthodox'); lm[23] = g[23]; lm[24] = g[24]; }).includes('noHip'));
  const out = E.figure(E.moveParams('1', 190), 'orthodox');
  const r = run(['1'], { tail: 1500, edit: (lm, t) => { if (t > 1190 && t < 2200) out.forEach((p, i) => { lm[i] = { ...p }; }); } });
  assert.ok(r.faults.includes('slowReturn')); assert.equal(r.stats.punches[0].score, 86);
});
test('unseen legs are left out of the verdict, not guessed', () => {
  const r = run(['1', 'guard', 'guard', 'guard', 'guard'], { edit: (lm) => { for (let i = 25; i < 33; i++) { lm[i].visibility = 0.1; lm[i].x = 0; } } });
  assert.equal(r.stats.legMs, 0); assert.ok(!E.roundScore(r.stats).parts.some((p) => p.id === 'stance'));
});
test('the coach never nags: 5s between cues, 15s before repeating one', () => {
  const c = E.createCoach(), f = (id, t) => c.consider({ type: 'fault', id, t }, t);
  assert.equal(f('guardLow', 0), 'guardLow'); assert.equal(f('tall', 3000), null);
  assert.equal(f('guardLow', 6000), null); assert.equal(f('tall', 6000), 'tall'); assert.equal(f('guardLow', 16000), 'guardLow');
});
test('callouts fit the round, never overlap, and stay at your level', () => {
  for (const level of [1, 2, 3]) for (const demo of [false, true]) {
    const p = E.calloutPlan({ level, ms: 120000, seed: 'x', demo });
    assert.ok(p.length >= 8, `${level} ${p.length}`);
    p.forEach((c, i) => { assert.ok(c.goAt > c.t && c.end > c.goAt && c.end <= 120000); if (i) assert.ok(c.t > p[i - 1].end); });
    deepEq(p, E.calloutPlan({ level, ms: 120000, seed: 'x', demo }));
  }
});
test('beat plan sits on the grid and judges timing', () => {
  const p = E.beatPlan({ level: 1, ms: 60000, bpm: 100, seed: 's' });
  assert.ok(p.length > 20); p.forEach((b) => { assert.ok(Math.abs(b.t / 600 - Math.round(b.t / 600)) < 1e-6); assert.ok(!E.MOVES[b.code].defence); });
  assert.equal(E.judgeBeat(p, p[0].code, p[0].t + 150, 100).hit.grade, 'on');
  assert.equal(E.judgeBeat(p, p[1].code, p[1].t - 200, 0).hit.grade, 'early');
  assert.equal(E.judgeBeat(p, '1', 0, 0), null);
  assert.equal(E.judgeBeat(p, p[0].code, p[0].t, 0), null, 'a beat is only hit once');
});
test('matcher wants the order, forgives head versus body', () => {
  const m = E.createMatcher(['1', '2b', 'SL']);
  assert.ok(m.push('1')); assert.ok(!m.push('3')); assert.ok(m.push('2')); assert.ok(!m.push('SR')); assert.ok(m.push('SL')); assert.ok(m.done());
  deepEq(m.result(), { hit: 3, total: 3, wrong: 2 });
});
test('no punches means no score, not a perfect one', () => assert.equal(E.roundScore(run(['guard', 'guard', 'guard', 'guard']).stats).score, null));
test('missed callouts pull the score down', () => {
  const s = run(['1', '2']).stats;
  assert.equal(E.roundScore(s, { hit: 4, total: 4 }).score, 100); assert.ok(E.roundScore(s, { hit: 1, total: 4 }).score < 80);
});
test('daily plan is stable through the day, chases your weak spot, moves through lessons', () => {
  const a = E.dailyPlan({ now: NOW, tz: 0, level: 2, learned: [] });
  deepEq(a, E.dailyPlan({ now: NOW + 5 * E.HOUR, tz: 0, level: 2, learned: [] }));
  assert.equal(a.steps[1].lesson, 'stance');
  const b = E.dailyPlan({ now: NOW, tz: 0, level: 2, learned: ['stance'], focus: 'noHip' });
  assert.equal(b.steps[1].lesson, 'guard'); deepEq(b.steps[2].combos[0], E.FAULTS.noHip.drill);
});
test('guided lists do not repeat a move', () => { const g = E.guided('warmup', 8, 30, 'q'); assert.equal(new Set(g.map((x) => x.name)).size, 8); });
test('streak counts local days and survives until midnight', () => {
  const d = E.DAY;
  assert.equal(E.streak([NOW - d, NOW - 2 * d], NOW, 0), 2); assert.equal(E.streak([NOW, NOW - d, NOW - 3 * d], NOW, 0), 2); assert.equal(E.streak([NOW - 2 * d], NOW, 0), 0);
});
test('summary totals the week and finds the focus', () => {
  const s = E.summary([{ ts: NOW, ms: 60000, punches: 40, score: 70, faults: { tall: 2, guardLow: 5 } }, { ts: NOW - 30 * E.DAY, ms: 9, punches: 10, score: 50, faults: { short: 99 } }], NOW, 0);
  assert.equal(s.punches, 50); assert.equal(s.week[6].ms, 60000); assert.equal(s.focus, 'guardLow'); deepEq(s.scores.map((x) => x.score), [50, 70]);
});
test('achievements, training days and reaction median', () => {
  const day = (n, o = {}) => ({ ts: NOW - n * E.DAY, rounds: 4, punches: 400, score: 70, ...o });
  const got = (list) => E.achievements(list, [], 0).filter((a) => a.got).map((a) => a.name);
  deepEq(got([]), []);
  deepEq(got([day(20), day(21), day(22)]), ['First bell', 'Ten rounds', 'Thousand punches', 'Three in a row'], 'a past streak still counts');
  assert.ok(got([day(0, { react: 800, score: 90 })]).includes('Clean work')); assert.ok(!got([day(0)]).includes('Quick head'));
  assert.equal(E.weekDays([day(0), day(0), day(3), day(9)], NOW, 0), 2);
  assert.equal(E.median([]), null); assert.equal(E.median([900, 700, 800]), 800);
});
test('every lesson and fault points at moves that exist', () => {
  for (const c of E.COURSES) for (const l of c.lessons) { l.figure.forEach((m) => assert.ok(E.KEYS[m], m)); l.try.flat().forEach((m) => assert.ok(E.MOVES[m], m)); }
  for (const f of Object.values(E.FAULTS)) f.drill.forEach((m) => assert.ok(E.MOVES[m]));
});
/* ---- the 3D fighter: motion.js on the real skeleton from fighter.bin */
const solveAt = (moves, t, o) => M.solve(RIG, M.pose(moves, t, { gap: 120, ...o }).p);
test('fighter moves keep the engine\'s timing, so calls, beats and impact rings line up', () => {
  for (const k in E.KEYS) { assert.ok(M.MOVES[k], k); assert.equal(M.MOVES[k].ms, E.KEYS[k].ms, k); assert.equal(M.MOVES[k].strike, E.KEYS[k].strike, k); }
});
test('every punch lands on its target with a straight or bent arm as it should', () => {
  for (const c of PUNCHES) {
    const mv = M.MOVES[c], J = solveAt([c], mv.strike), s = mv.hand, want = mv.keys[1][2][s + 't'] || M.GUARD[s + 't'];
    assert.ok(M.math.len(M.math.sub(J['hand' + s].p, want)) < 0.05, `${c} misses by ${M.math.len(M.math.sub(J['hand' + s].p, want)).toFixed(3)}m`);
    const reach = M.math.len(M.math.sub(J['hand' + s].p, J['arm' + s].p)) / 0.56;
    if (c[0] <= '2') assert.ok(reach > 0.9, `${c} reach ${reach}`); else assert.ok(reach < 0.97, `${c} reach ${reach}`);
  }
});
test('the fighter never teleports: no joint outruns a fast hand, at any seam between moves', () => {
  for (const list of [...E.COMBOS.map((c) => c.moves), ['step'], ['pivot'], ['DF', 'DB', 'DL', 'DR']]) {
    const total = M.locate(list, 0, 120, 600).total; let prev = null;
    for (let t = 0; t <= total + 40; t += 8) {
      const J = solveAt(list, t, { loop: 600, clock: 0 });
      for (const b of RIG.bones) {
        assert.ok(J[b].p.every(Number.isFinite), b); assert.ok(J[b].p[1] > -0.02, `${list} ${b} under the floor`);
        if (prev) { const v = M.math.len(M.math.sub(J[b].p, prev[b].p)) / 0.008; assert.ok(v < 14, `${list} ${b} ${v.toFixed(1)}m/s at ${t}`); }
      }
      prev = J;
    }
  }
});
test('the bag settles between rounds', () => { const at = (ago) => Math.abs(M.bagSwing([{ code: '2', ago }])); assert.equal(at(0), 0); assert.ok(at(400) > 0.03); assert.ok(at(8000) < 0.001); });
test('framing asks for feet, then approves', () => {
  const img = E.project(E.figure(E.GUARD, 'orthodox'), 0, 0.6);
  assert.ok(E.framing(img).ok); img[27].visibility = 0.1; assert.ok(E.framing(img).upper); assert.ok(!E.framing(null).ok);
});

let failed = 0;
for (const [n, f] of tests) { try { f(); console.log('  ok  ' + n); } catch (e) { failed++; console.log('FAIL  ' + n + '\n      ' + String(e.message).slice(0, 400)); } }
console.log(`\ncornerman: ${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
