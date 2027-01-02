/**
 * Cornerman engine — every rule of the boxing coach, with no DOM and no I/O.
 *
 * Coordinates follow MediaPipe's pose "world landmarks": metres, origin at the
 * hips, x to the image right, y DOWN, z away from the camera. The boxer faces
 * the camera, so their own left side is at +x and a punch travels toward -z.
 *
 * Four parts: a 3D figure that can throw every move (drives the lesson
 * animations, and is what the tests feed the detector), the tracker that turns
 * frames into punches / defence / form faults, drill scheduling and judging,
 * and the daily plan + progress maths.
 */
(function (root) {
  'use strict';

  var SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

  /* ------------------------------------------------ small maths */
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function add(a, b, k) { k = k === undefined ? 1 : k; return { x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k }; }
  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function len(a) { return Math.sqrt(dot(a, a)); }
  function dist(a, b) { return len(sub(a, b)); }
  function norm(a) { var l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; }
  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }; }
  function angleAt(a, b, c) { // degrees at b
    var u = norm(sub(a, b)), v = norm(sub(c, b));
    return Math.acos(clamp(dot(u, v), -1, 1)) * 180 / Math.PI;
  }
  function yawOf(left, right) { return Math.atan2(-(left.z - right.z), left.x - right.x) * 180 / Math.PI; }
  function hash(str) { // FNV-1a
    var h = 0x811c9dc5; str = String(str);
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }
  function pick(list, seed) { return list[hash(seed) % list.length]; }

  /* ------------------------------------------------ vocabulary */
  var LM = { nose: 0, earL: 7, earR: 8, shL: 11, shR: 12, elL: 13, elR: 14, wrL: 15, wrR: 16,
    hipL: 23, hipR: 24, knL: 25, knR: 26, anL: 27, anR: 28, heelL: 29, heelR: 30, toeL: 31, toeR: 32 };
  var BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16],
    [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];

  // Odd numbers are the lead hand, even numbers the rear: the usual gym count.
  var MOVES = {
    '1': { name: 'Jab', say: 'jab', hand: 'lead' },
    '2': { name: 'Cross', say: 'cross', hand: 'rear' },
    '3': { name: 'Lead hook', say: 'hook', hand: 'lead' },
    '4': { name: 'Rear hook', say: 'rear hook', hand: 'rear' },
    '5': { name: 'Lead uppercut', say: 'lead uppercut', hand: 'lead' },
    '6': { name: 'Rear uppercut', say: 'uppercut', hand: 'rear' },
    '1b': { name: 'Body jab', say: 'jab to the body', hand: 'lead' },
    '2b': { name: 'Body cross', say: 'cross to the body', hand: 'rear' },
    'SL': { name: 'Slip left', say: 'slip left', defence: true },
    'SR': { name: 'Slip right', say: 'slip right', defence: true },
    'D': { name: 'Duck', say: 'duck', defence: true }
  };

  var COMBOS = [
    { level: 1, moves: ['1'] }, { level: 1, moves: ['1', '1'] }, { level: 1, moves: ['1', '2'] },
    { level: 1, moves: ['1', '1', '2'] }, { level: 1, moves: ['2', '3'] }, { level: 1, moves: ['1', '2', '3'] },
    { level: 2, moves: ['1', '2', '3', '2'] }, { level: 2, moves: ['1', '6', '3'] }, { level: 2, moves: ['1', '2b'] },
    { level: 2, moves: ['1b', '2'] }, { level: 2, moves: ['1', '2', 'SL', '2'] }, { level: 2, moves: ['2', '3', '2'] },
    { level: 2, moves: ['1', '2', 'D', '2'] }, { level: 2, moves: ['5', '2'] },
    { level: 3, moves: ['1', '2', '5', '2'] }, { level: 3, moves: ['1', '2', 'SL', '3', '2'] },
    { level: 3, moves: ['6', '3', '2'] }, { level: 3, moves: ['1', '1b', '2', '3'] },
    { level: 3, moves: ['1', 'SR', '2', '3', '2'] }, { level: 3, moves: ['3', '4', '3'] },
    { level: 3, moves: ['1', '2', '3', 'D', '3', '2'] }
  ];
  var LEVELS = ['New to boxing', 'Some rounds in', 'Experienced'];

  function sayCombo(moves) { return moves.map(function (m) { return MOVES[m].say; }).join(', '); }
  function combosFor(level) { // your level plus the one below, so there is always something familiar
    return COMBOS.filter(function (c) { return c.level <= level && c.level >= level - 1; });
  }

  /* ------------------------------------------------ the 3D figure */
  var UPPER = 0.28, FORE = 0.26, THIGH = 0.44, SHIN = 0.42;
  var GUARD = { yaw: 35, hipYaw: 30, lean: 0, dip: 0.06, stepX: 0, stepZ: 0,
    lead: [0.08, -0.60, -0.34], rear: [-0.08, -0.575, -0.16],
    leadPole: [0.15, 1, 0], rearPole: [-0.15, 1, 0], leadFoot: [0.15, -0.26], rearFoot: [-0.17, 0.25] };
  // [time ms, overrides of GUARD]; each move starts and ends in guard.
  var KEYS = {
    '1': { ms: 460, strike: 190, keys: [[190, { yaw: 44, lead: [0.05, -0.57, -0.70] }]] },
    '1b': { ms: 560, strike: 240, keys: [[240, { yaw: 44, dip: 0.22, lead: [0.05, -0.26, -0.64] }]] },
    '2': { ms: 520, strike: 220, keys: [[220, { yaw: -25, hipYaw: -15, lead: [0.10, -0.62, -0.17], rear: [-0.02, -0.57, -0.60] }]] },
    '2b': { ms: 600, strike: 260, keys: [[260, { yaw: -25, hipYaw: -15, dip: 0.24, lead: [0.10, -0.62, -0.17], rear: [-0.02, -0.27, -0.58] }]] },
    '3': { ms: 600, strike: 280, keys: [[150, { yaw: 50, hipYaw: 42, lead: [0.27, -0.55, -0.32], leadPole: [1, 0.2, 0] }],
      [280, { yaw: -5, hipYaw: -5, lead: [-0.02, -0.56, -0.36], leadPole: [1, -0.1, 0], rear: [-0.10, -0.62, -0.20] }]] },
    '4': { ms: 620, strike: 290, keys: [[150, { yaw: 38, rear: [-0.28, -0.55, -0.12], rearPole: [-1, 0.2, 0] }],
      [290, { yaw: -35, hipYaw: -25, rear: [0.02, -0.56, -0.44], rearPole: [-1, -0.1, 0], lead: [0.11, -0.62, -0.17] }]] },
    '5': { ms: 620, strike: 300, keys: [[160, { yaw: 48, hipYaw: 42, dip: 0.14, lead: [0.14, -0.34, -0.26] }],
      [300, { yaw: 12, hipYaw: 8, dip: 0.04, lead: [0.05, -0.64, -0.40], rear: [-0.10, -0.62, -0.20] }]] },
    '6': { ms: 640, strike: 310, keys: [[160, { yaw: 40, dip: 0.14, rear: [-0.14, -0.34, -0.08] }],
      [310, { yaw: -25, hipYaw: -18, dip: 0.04, rear: [-0.02, -0.64, -0.42], lead: [0.10, -0.62, -0.17] }]] },
    'SL': { ms: 620, strike: 260, keys: [[260, { lean: 0.20, dip: 0.12, yaw: 42 }]] },
    'SR': { ms: 620, strike: 260, keys: [[260, { lean: -0.20, dip: 0.12, yaw: 10 }]] },
    'D': { ms: 760, strike: 330, keys: [[330, { dip: 0.34 }]] },
    'step': { ms: 900, strike: 300, keys: [[300, { leadFoot: [0.15, -0.44], dip: 0.10 }], [620, { leadFoot: [0.15, -0.34], rearFoot: [-0.17, 0.16] }]] },
    'pivot': { ms: 1100, strike: 450, keys: [[450, { yaw: 62, hipYaw: 60, rearFoot: [-0.02, 0.30] }]] },
    // footwork on a diamond: front, back, left and right points
    'DF': { ms: 1200, strike: 380, keys: [[380, { leadFoot: [0.05, -0.5], dip: 0.14 }]] },
    'DB': { ms: 1200, strike: 380, keys: [[380, { rearFoot: [-0.05, 0.5], dip: 0.14 }]] },
    'DL': { ms: 1200, strike: 380, keys: [[380, { leadFoot: [0.5, -0.1], lean: 0.1, dip: 0.14 }]] },
    'DR': { ms: 1200, strike: 380, keys: [[380, { rearFoot: [-0.5, 0.1], lean: -0.1, dip: 0.14 }]] },
    'guard': { ms: 1400, strike: 700, keys: [[700, { dip: 0.085 }]] }
  };

  function mix(a, b, t) {
    var o = {};
    for (var k in GUARD) {
      var p = a[k] === undefined ? GUARD[k] : a[k], q = b[k] === undefined ? GUARD[k] : b[k];
      o[k] = Array.isArray(p) ? p.map(function (v, i) { return lerp(v, q[i], t); }) : lerp(p, q, t);
    }
    return o;
  }
  function moveParams(code, t) {
    var mv = KEYS[code];
    if (!mv || t <= 0 || t >= mv.ms) return mix(GUARD, GUARD, 0);
    var keys = [[0, {}]].concat(mv.keys, [[mv.ms, {}]]);
    for (var i = 1; i < keys.length; i++) {
      if (t <= keys[i][0]) {
        var u = (t - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]);
        return mix(keys[i - 1][1], keys[i][1], u * u * (3 - 2 * u));
      }
    }
    return mix(GUARD, GUARD, 0);
  }
  function joint(a, b, l1, l2, pole) { // two-bone IK: returns the middle joint and the reachable end
    var d = sub(b, a), L = len(d), u = norm(d), reach = Math.min(L, (l1 + l2) * 0.995);
    var along = (l1 * l1 - l2 * l2 + reach * reach) / (2 * reach);
    var side = sub(pole, { x: u.x * dot(pole, u), y: u.y * dot(pole, u), z: u.z * dot(pole, u) });
    return { mid: add(add(a, u, along), norm(side), Math.sqrt(Math.max(0, l1 * l1 - along * along))), end: add(a, u, reach) };
  }
  function P(a) { return { x: a[0], y: a[1], z: a[2] }; }

  /** Build 33 landmarks from figure parameters. Southpaw is the mirror image. */
  function figure(p, stance) {
    var lm = []; for (var i = 0; i < 33; i++) lm.push(null);
    var spin = function (deg, half) { var r = deg * Math.PI / 180; return { x: Math.cos(r) * half, y: 0, z: -Math.sin(r) * half }; };
    var neck = { x: p.lean * 0.7, y: -0.50, z: -0.02 }, s = spin(p.yaw, 0.18), h = spin(p.hipYaw, 0.11);
    var O = { x: 0, y: 0, z: 0 };
    lm[11] = add(neck, s); lm[12] = add(neck, s, -1); lm[23] = add(O, h); lm[24] = add(O, h, -1);
    var nose = { x: p.lean, y: -0.68, z: -0.12 }; lm[0] = nose;
    for (i = 1; i <= 10; i++) lm[i] = { x: nose.x + (i < 4 || i === 7 || i === 9 ? 0.03 : -0.03), y: nose.y - 0.03, z: nose.z + 0.02 };
    lm[7] = { x: nose.x + 0.075, y: -0.70, z: -0.02 }; lm[8] = { x: nose.x - 0.075, y: -0.70, z: -0.02 };
    lm[9].y = lm[10].y = nose.y + 0.05;
    var shift = { x: p.lean * 0.7, y: 0, z: 0 };
    var a = joint(lm[11], add(P(p.lead), shift), UPPER, FORE, P(p.leadPole)); lm[13] = a.mid; lm[15] = a.end;
    a = joint(lm[12], add(P(p.rear), shift), UPPER, FORE, P(p.rearPole)); lm[14] = a.mid; lm[16] = a.end;
    var hand = function (w, e, to) { var d = norm(sub(w, e)); to.forEach(function (n) { lm[n] = add(w, d, 0.07); }); };
    hand(lm[15], lm[13], [17, 19, 21]); hand(lm[16], lm[14], [18, 20, 22]);
    var floor = 0.82 - p.dip;
    a = joint(lm[23], { x: p.leadFoot[0], y: floor, z: p.leadFoot[1] }, THIGH, SHIN, { x: 0.3, y: 0, z: -1 }); lm[25] = a.mid; lm[27] = a.end;
    a = joint(lm[24], { x: p.rearFoot[0], y: floor, z: p.rearFoot[1] }, THIGH, SHIN, { x: -0.5, y: 0, z: -1 }); lm[26] = a.mid; lm[28] = a.end;
    lm[29] = add(lm[27], { x: 0, y: 0.03, z: 0.05 }); lm[30] = add(lm[28], { x: 0, y: 0.03, z: 0.05 });
    lm[31] = add(lm[27], { x: 0.02, y: 0.05, z: -0.15 }); lm[32] = add(lm[28], { x: -0.09, y: 0.05, z: -0.12 });
    lm.forEach(function (q) { q.visibility = 1; });
    return stance === 'southpaw' ? mirrorBody(lm) : lm;
  }
  function mirrorBody(lm) { // negate x and swap left/right landmark pairs
    var out = lm.map(function (q) { return { x: -q.x, y: q.y, z: q.z, visibility: q.visibility }; });
    var swap = function (i, j) { var t = out[i]; out[i] = out[j]; out[j] = t; };
    for (var i = 1; i <= 3; i++) swap(i, i + 3);
    for (i = 7; i < 33; i += 2) swap(i, i + 1);
    return out;
  }
  function comboMs(moves, gap) { return moves.reduce(function (s, m) { return s + KEYS[m].ms + (gap || 0); }, 0); }
  function comboPose(moves, t, stance, gap) {
    gap = gap || 0;
    // A southpaw is drawn as a mirror image, which would also flip left and right: undo that.
    if (stance === 'southpaw') moves = moves.map(function (m) { return m === 'SL' ? 'SR' : m === 'SR' ? 'SL' : m; });
    for (var i = 0; i < moves.length; i++) {
      var ms = KEYS[moves[i]].ms;
      if (t < ms) return { lm: figure(moveParams(moves[i], t), stance), index: i };
      t -= ms + gap;
      if (t < 0) return { lm: figure(GUARD, stance), index: i };
    }
    return { lm: figure(GUARD, stance), index: -1 };
  }
  /** World landmarks to 0..1 image space, seen from `viewYaw` degrees around the boxer. */
  function project(lm, viewYaw, aspect) {
    var r = (viewYaw || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), k = 0.46;
    var drop = Math.max(lm[27].y, lm[28].y); // keep the feet planted on the floor line
    return lm.map(function (q) {
      var x = q.x * c - q.z * s, z = q.x * s + q.z * c, f = k / (1 + z * 0.18);
      return { x: 0.5 + x * f / (aspect || 1), y: 0.88 + (q.y - drop) * f, z: z, visibility: q.visibility };
    });
  }

  /* ------------------------------------------------ form faults */
  var FAULTS = {
    guardLow: { name: 'Hands dropping', cue: 'Hands up, by your cheeks.', fix: 'Rest both gloves against your cheekbones and keep them there between punches.', drill: ['1', '2'] },
    otherHand: { name: 'Free hand leaves the chin', cue: 'Keep the other hand home.', fix: 'While one hand punches, the other stays glued to your chin.', drill: ['1', '2', '3'] },
    slowReturn: { name: 'Slow to recover', cue: 'Snap it back to your chin.', fix: 'Pull the punch back along the line it went out, as fast as you threw it.', drill: ['1', '1'] },
    short: { name: 'Short punches', cue: 'Finish the punch. Reach.', fix: 'Let the shoulder roll up to your chin so the arm reaches full length.', drill: ['1', '2'] },
    noHip: { name: 'Arm punching', cue: 'Turn your hip into it.', fix: 'Spin the back heel out first. The hip follows, then the hand.', drill: ['2', '3', '2'] },
    elbows: { name: 'Elbows flaring', cue: 'Tuck your elbows in.', fix: 'Elbows cover your ribs. Point them at the floor.', drill: ['1', '2b'] },
    narrow: { name: 'Feet too close', cue: 'Widen your stance.', fix: 'Set your feet a little wider than your shoulders so a push cannot tip you.', drill: ['1', '2'] },
    wide: { name: 'Feet too wide', cue: 'Bring your feet in a little.', fix: 'If you cannot step without lunging, you are too wide.', drill: ['1', '1', '2'] },
    square: { name: 'Standing square', cue: 'Turn side-on. Lead foot forward.', fix: 'Lead foot in front, back foot behind and out to the side. Show less chest.', drill: ['1', '2'] },
    crossed: { name: 'Feet crossing', cue: 'Uncross your feet.', fix: 'The foot nearest where you are going moves first. The other follows.', drill: ['1', '1'] },
    tall: { name: 'Legs straight', cue: 'Bend your knees.', fix: 'Sit an inch lower. Soft knees let you move and punch from the floor.', drill: ['2', '3'] }
  };
  var STANCE_FAULTS = ['narrow', 'wide', 'square', 'crossed', 'tall', 'elbows'];
  var HOLD_MS = 700; // a posture has to be wrong for this long before it counts

  /** Which postures are wrong in one frame. `null` for groups we cannot see. */
  function posture(lm, stance) {
    var see = function (ids) { return ids.every(function (i) { return lm[i].visibility === undefined || lm[i].visibility > 0.5; }); };
    var lead = stance === 'southpaw' ? 'R' : 'L', rear = lead === 'L' ? 'R' : 'L', out = { arms: null, legs: null };
    var shY = (lm[11].y + lm[12].y) / 2, sw = Math.max(0.28, dist(lm[11], lm[12]));
    if (see([11, 12, 13, 14, 15, 16])) {
      var flare = function (sd) { return Math.abs(lm[LM['el' + sd]].x - lm[LM['sh' + sd]].x) > 0.20; };
      out.arms = { leadLow: lm[LM['wr' + lead]].y > shY + 0.06, rearLow: lm[LM['wr' + rear]].y > shY + 0.06, elbows: flare('L') && flare('R') };
      out.arms.guardLow = out.arms.leadLow || out.arms.rearLow;
    }
    if (see([23, 24, 25, 26, 27, 28])) {
      var a = lm[LM['an' + lead]], b = lm[LM['an' + rear]], gap = Math.hypot(a.x - b.x, a.z - b.z);
      var side = lead === 'L' ? 1 : -1;
      out.legs = {
        narrow: gap < sw * 0.85, wide: gap > sw * 2.6,
        crossed: (a.x - b.x) * side < -0.06,
        square: gap >= sw * 0.85 && (b.z - a.z) < 0.06 && Math.abs(yawOf(lm[11], lm[12])) < 10,
        tall: angleAt(lm[23], lm[25], lm[27]) > 172 && angleAt(lm[24], lm[26], lm[28]) > 172
      };
    }
    return out;
  }

  /* ------------------------------------------------ the tracker */
  var START_SPEED = 1.3, MAX_BURST = 650;

  function punchScore(faults) {
    var cost = { otherHand: 18, slowReturn: 14, short: 20, noHip: 18 }, s = 100;
    faults.forEach(function (f) { s -= cost[f] || 0; });
    return Math.max(0, s);
  }

  /**
   * Feed it frames in time order; it returns what happened in each:
   *   {type:'punch', code, hand, t, speed, faults, score}
   *   {type:'defence', code, t}      {type:'fault', id, t}
   * A punch is reported at full extension; 'slowReturn' is added to that same
   * event object a moment later, once we know whether the hand came home.
   */
  function createTracker(opts) {
    var stance = (opts && opts.stance) || 'orthodox';
    var hist = [], arms = { L: { state: 'idle' }, R: { state: 'idle' } };
    var held = {}, base = null, out = { x: false, d: false }, lastPunch = -1e9, lastT = null;
    var stats = { ms: 0, guardMs: 0, guardBad: 0, legMs: 0, legBad: 0, punches: [], defence: [], faults: {}, topSpeed: 0 };

    function fault(id, t, events) { stats.faults[id] = (stats.faults[id] || 0) + 1; events.push({ type: 'fault', id: id, t: t }); }
    function snap(lm, sd) {
      var sh = lm[LM['sh' + sd]], el = lm[LM['el' + sd]], w = lm[LM['wr' + sd]];
      return { w: w, sh: sh, el: el, ext: dist(w, sh) / Math.max(0.3, dist(sh, el) + dist(el, w)), angle: angleAt(sh, el, w) };
    }
    function classify(sd, buf) {
      var first = buf[0], last = buf[buf.length - 1], far = buf[0], low = buf[0], i;
      for (i = 0; i < buf.length; i++) { if (buf[i].ext > far.ext) far = buf[i]; if (buf[i].w.y > low.w.y) low = buf[i]; }
      var lead = (sd === 'L') === (stance === 'orthodox'), side = sd === 'L' ? 1 : -1;
      if (last.w.y > -0.12) return null;                       // hand finished at the hip: that is a drop
      var out2 = Math.hypot(far.w.x - first.w.x, far.w.z - first.w.z);
      if (far.angle >= 118 && far.ext - first.ext > 0.14 && out2 > 0.15) {
        var after = buf[buf.indexOf(far) + 1]; if (after) far.dt = Math.max(far.dt, after.dt);
        var body = far.w.y - far.sh.y > 0.16;
        return { code: (lead ? '1' : '2') + (body ? 'b' : ''), at: far };
      }
      if (last.angle > 145 || last.ext < 0.56) return null;  // ended back in guard: a hand coming home, not a punch
      var rise = low.w.y - last.w.y, inward = (first.w.x - last.w.x) * side;
      if (rise > 0.15 && low.w.y < -0.18 && last.el.y > last.w.y + 0.08 && last.el.y - last.sh.y > 0.08) return { code: lead ? '5' : '6', at: last };
      if (inward > 0.09 && last.el.y - last.sh.y < 0.14 && Math.abs(last.w.y - last.sh.y) < 0.3) return { code: lead ? '3' : '4', at: last };
      return null;
    }
    function judge(code, sd, at, t, top) {
      var faults = [], other = sd === 'L' ? 'R' : 'L', now = at.lm, hip = yawOf(now[23], now[24]), turn = 0, seen = 0, stall = 0, before = null;
      // The biggest hip turn in the run-up, so a stalled frame can't make us compare against the previous punch.
      hist.forEach(function (f) { if (f.t >= t - 450 && f.t <= t) { if (before !== null) stall = Math.max(stall, f.t - before); before = f.t; seen++; turn = Math.max(turn, Math.abs(hip - yawOf(f.lm[23], f.lm[24]))); } });
      if (now[LM['wr' + other]].y > now[LM['sh' + other]].y + 0.06) faults.push('otherHand');
      if ((code[0] === '1' || code[0] === '2') && at.angle < 146 && at.dt <= 70) faults.push('short');
      if (seen > 3 && stall <= 120 && code !== '1' && code !== '1b' && turn < 10) faults.push('noHip');
      return { type: 'punch', code: code, hand: MOVES[code].hand, t: t, speed: Math.round(top * 10) / 10, faults: faults, score: punchScore(faults) };
    }

    function push(t, lm) {
      var events = [], prev = hist[hist.length - 1];
      if (prev && t <= prev.t) return events;
      if (prev && t - prev.t > 500) { hist = []; prev = null; held = {}; arms = { L: { state: 'idle' }, R: { state: 'idle' } }; }
      var dt = prev ? t - prev.t : 0;
      hist.push({ t: t, lm: lm }); while (hist.length && hist[0].t < t - 900) hist.shift();
      if (!prev) return events;
      stats.ms += dt;
      var post = posture(lm, stance), busy = false;

      ['L', 'R'].forEach(function (sd) {
        var arm = arms[sd];
        if (!post.arms) { arm.state = 'idle'; return; }
        var s = snap(lm, sd), p = snap(prev.lm, sd); s.lm = lm; p.lm = prev.lm; s.t = t; p.t = prev.t; s.dt = p.dt = dt; // below ~15fps full extension falls between frames, so 'short' isn't judged
        var v = len(sub(s.w, p.w)) / (dt / 1000);
        if (v > 14) { arm.state = 'idle'; return; }            // tracking glitch, not a hand
        if (arm.state === 'recover') {
          var home = s.w.y < s.sh.y + 0.04 && s.ext < 0.72;
          arm.min = Math.min(arm.min, s.ext);
          if (home && arm.home === null) arm.home = t;
          var again = s.ext > arm.min + 0.10 && arm.min < 0.78;
          if (again || (home && v < 0.9) || t - arm.t > 620) {
            if (arm.home === null || arm.home - arm.t > 480) {
              arm.ev.faults.push('slowReturn'); arm.ev.score = punchScore(arm.ev.faults); fault('slowReturn', t, events);
            }
            arm.state = 'idle';
            if (!again) return;
          } else { busy = true; return; }
        }
        if (arm.state === 'idle') {
          if (v < START_SPEED) return;
          arm.state = 'burst'; arm.buf = [p, s]; arm.top = v; busy = true; return;
        }
        arm.buf.push(s); arm.top = Math.max(arm.top, v); busy = true;
        if (v > arm.top * 0.45 && t - arm.buf[0].t < MAX_BURST) return;
        var hit = classify(sd, arm.buf);
        if (!hit) { arm.state = 'idle'; return; }
        var ev = judge(hit.code, sd, hit.at, hit.at.t, arm.top);
        ev.faults.forEach(function (f) { fault(f, t, events); });
        stats.punches.push(ev); stats.topSpeed = Math.max(stats.topSpeed, ev.speed); events.push(ev); lastPunch = t;
        arm.state = 'recover'; arm.t = hit.at.t; arm.ev = ev; arm.home = null; arm.min = s.ext;
      });

      // Head movement, against a slowly adapting idea of where the head normally is.
      var tall = post.legs ? (lm[27].y + lm[28].y) / 2 - lm[0].y : null, x = lm[0].x;
      if (!base) base = { x: x, tall: tall };
      if (base.tall === null) base.tall = tall;
      var dx = x - base.x, dd = tall === null || base.tall === null ? 0 : base.tall - tall;
      // Dipping into a body shot is part of the punch, so wait for a moving hand to settle first.
      var throwing = arms.L.state === 'burst' || arms.R.state === 'burst';
      if (!out.x && !throwing && Math.abs(dx) > 0.11 && dd < 0.2) { out.x = true; note(dx > 0 ? 'SL' : 'SR'); }
      else if (out.x && Math.abs(dx) < 0.06) out.x = false;
      if (!out.d && !throwing && dd > 0.17 && Math.abs(dx) < 0.11) { out.d = true; note('D'); }
      else if (out.d && dd < 0.08) out.d = false;
      function note(code) { if (t - lastPunch < 120) return; var e = { type: 'defence', code: code, t: t }; stats.defence.push(e); events.push(e); }
      var k = (out.x || out.d || busy) ? dt / 9000 : dt / 1200; k = Math.min(k, 1);
      base.x = lerp(base.x, x, k); if (tall !== null) base.tall = lerp(base.tall, tall, k);

      // Posture: only judged between punches, and only after it has been wrong a while.
      var quiet = !busy && t - lastPunch > 350 && !out.x && !out.d, bad = {};
      if (post.arms) {
        if (quiet) { stats.guardMs += dt; if (post.arms.guardLow) stats.guardBad += dt; bad.guardLow = post.arms.guardLow; bad.elbows = post.arms.elbows && !post.arms.guardLow; }
      }
      if (post.legs) {
        var any = post.legs.narrow || post.legs.wide || post.legs.crossed || post.legs.square || post.legs.tall;
        if (quiet) { stats.legMs += dt; if (any) stats.legBad += dt; for (var id in post.legs) bad[id] = post.legs[id]; }
      }
      if (quiet) for (var f in bad) {
        if (!bad[f]) { held[f] = 0; continue; }
        var before = held[f] || 0; held[f] = before + dt;
        // report at HOLD_MS, then again every four seconds it stays wrong
        if (before < HOLD_MS && held[f] >= HOLD_MS) fault(f, t, events);
        else if (held[f] > HOLD_MS + 4000) { held[f] = HOLD_MS; fault(f, t, events); }
      }
      return events;
    }
    return { push: push, stats: stats };
  }

  /* ------------------------------------------------ what the coach says, and when */
  function createCoach() {
    var last = -1e9, per = {}, praise = -1e9, clean = 0;
    return {
      /** Returns a fault id to speak, 'praise', or null. Never talks over itself. */
      consider: function (ev, t) {
        if (ev.type === 'punch') clean = ev.faults.length ? 0 : clean + 1;
        if (ev.type === 'fault') {
          clean = 0;
          if (t - last < 5000 || t - (per[ev.id] === undefined ? -1e9 : per[ev.id]) < 15000) return null;
          last = t; per[ev.id] = t; return ev.id;
        }
        if (clean >= 8 && t - last > 7000 && t - praise > 20000) { praise = last = t; clean = 0; return 'praise'; }
        return null;
      }
    };
  }
  var PRAISE = ['That is clean. Keep it.', 'Good shape. Same again.', 'Sharp. Stay there.', 'Hands are coming home. Good.'];

  /* ------------------------------------------------ drills */
  function spokenMs(moves) { return 500 + moves.length * 420; }

  /** Callouts for a round: [{t, moves, goAt, end}] in ms from the bell. */
  function calloutPlan(opts) {
    var list = opts.combos || combosFor(opts.level).map(function (c) { return c.moves; });
    var t = 1500, plan = [], i = 0, prev = -1, rest = [2600, 1900, 1300][opts.level - 1];
    while (true) {
      var n = hash(opts.seed + ':' + i) % list.length; if (n === prev && list.length > 1) n = (n + 1) % list.length; prev = n;
      var moves = list[n], show = opts.demo ? comboMs(moves, 120) + 700 : 0, goAt = t + Math.max(spokenMs(moves), show);
      var end = goAt + comboMs(moves, 150) + 1300;
      if (end > opts.ms) break;
      plan.push({ t: t, moves: moves, goAt: goAt, end: end }); t = end + rest; i++;
    }
    return plan;
  }
  function defencePlan(opts) {
    var codes = ['SL', 'SR', 'D'], plan = [], t = 2000, i = 0, gap = [2800, 2200, 1700][opts.level - 1];
    while (t + 1600 < opts.ms) { var c = [pick(codes, opts.seed + ':d' + i)]; plan.push({ t: t, moves: c, goAt: t, end: t + 1600 }); t += gap; i++; }
    return plan;
  }
  /** One punch a beat with a rest beat after each combo. */
  function beatPlan(opts) {
    var step = 60000 / opts.bpm, t = step * 4, plan = [], i = 0;
    var list = (opts.combos || combosFor(opts.level).map(function (c) { return c.moves; }))
      .map(function (m) { return m.filter(function (c) { return !MOVES[c].defence; }); });
    while (true) {
      var bar = pick(list, opts.seed + ':b' + (i >> 1)); // each combo comes round twice
      if (t + bar.length * step > opts.ms) break;
      for (var j = 0; j < bar.length; j++) { plan.push({ t: t, code: bar[j], bar: i, hit: null }); t += step; }
      t += step * (bar.length % 2 ? 1 : 2); i++;
    }
    return plan;
  }
  var BEAT_WINDOW = 260;
  /** Match a punch to the nearest open beat. Any punch counts for timing; the right one scores full. */
  function judgeBeat(plan, code, t, latency) {
    var best = null, at = t - (latency || 0);
    plan.forEach(function (b) { if (!b.hit && Math.abs(b.t - at) <= BEAT_WINDOW && (!best || Math.abs(b.t - at) < Math.abs(best.t - at))) best = b; });
    if (!best) return null;
    var off = Math.round(at - best.t), right = same(best.code, code);
    best.hit = { off: off, right: right, grade: Math.abs(off) <= 110 ? 'on' : off < 0 ? 'early' : 'late' };
    return best;
  }
  function same(want, got) { return want === got || (want[0] === got[0] && want.length <= 2 && !MOVES[want].defence && !MOVES[got].defence); } // head/body is not held against you
  function createMatcher(moves) {
    var i = 0, wrong = 0;
    return {
      push: function (code) { if (i < moves.length && same(moves[i], code)) { i++; return true; } wrong++; return false; },
      done: function () { return i >= moves.length; },
      result: function () { return { hit: i, total: moves.length, wrong: wrong }; }
    };
  }

  /* ------------------------------------------------ scoring */
  /** 0..100. Parts we could not see are left out rather than guessed. Null = nothing to score. */
  function roundScore(stats, drill) {
    var parts = [], avg = function (a) { return a.reduce(function (s, v) { return s + v; }, 0) / a.length; };
    if (stats.punches.length) parts.push({ id: 'technique', w: 45, v: avg(stats.punches.map(function (p) { return p.score; })) });
    if (stats.guardMs > 3000) parts.push({ id: 'guard', w: 25, v: 100 * (1 - stats.guardBad / stats.guardMs) });
    if (stats.legMs > 3000) parts.push({ id: 'stance', w: 15, v: 100 * (1 - stats.legBad / stats.legMs) });
    if (drill && drill.total) parts.push({ id: 'drill', w: 30, v: 100 * drill.hit / drill.total });
    // Standing in a perfect guard all round is not boxing: no work, no score.
    if (!stats.punches.length && !stats.defence.length) return { score: null, parts: [] };
    var W = parts.reduce(function (s, p) { return s + p.w; }, 0);
    return { score: W ? Math.round(parts.reduce(function (s, p) { return s + p.w * p.v; }, 0) / W) : null,
      parts: parts.map(function (p) { return { id: p.id, value: Math.round(p.v) }; }) };
  }
  function countPunches(punches) { var c = {}; punches.forEach(function (p) { c[p.code] = (c[p.code] || 0) + 1; }); return c; }
  function topFaults(map, n) {
    return Object.keys(map).filter(function (k) { return FAULTS[k] && map[k] > 0; }).sort(function (a, b) { return map[b] - map[a] || (a < b ? -1 : 1); }).slice(0, n || 3);
  }

  /* ------------------------------------------------ guided warm-up and stretch */
  var WARMUP = [
    ['Bounce on the spot', 'Light feet, heels just off the floor.'], ['Arm circles', 'Small to big, then the other way.'],
    ['Torso twists', 'Hands at your chin, turn from the hips.'], ['High knees', 'Easy pace. Breathe through your nose.'],
    ['Hip circles', 'Slow and wide. Both directions.'], ['Squat and stand', 'Chest up, sit back, drive up.'],
    ['Step and return', 'Forward, back, left, right, in your stance.'], ['Loose shadow boxing', 'Half speed, relaxed shoulders.']];
  var STRETCH = [
    ['Shoulder across the chest', 'Hold with the other arm. Swap halfway.'], ['Triceps behind the head', 'Gently press the elbow. Swap halfway.'],
    ['Chest opener', 'Clasp hands behind you and lift.'], ['Hip flexor lunge', 'Back knee down, hips forward. Swap halfway.'],
    ['Hamstring fold', 'Soft knees, let your head hang.'], ['Calf against the wall', 'Back heel down. Swap halfway.'],
    ['Wrist circles', 'Then press each palm back gently.'], ['Slow breathing', 'In for four, out for six.']];
  function guided(kind, count, sec, seed) {
    var src = kind === 'warmup' ? WARMUP : STRETCH, start = hash(seed) % src.length, out2 = [];
    for (var i = 0; i < count; i++) { var s = src[(start + i * 3) % src.length]; out2.push({ name: s[0], note: s[1], ms: sec * SECOND }); }
    return out2;
  }

  /* ------------------------------------------------ lessons */
  // `figure` is the looped animation, `try` the combos for the practice round.
  var COURSES = [
    { id: 'basics', name: 'Fundamentals', lessons: [
      { id: 'stance', name: 'Your stance', figure: ['guard'], points: ['Lead foot forward, back foot a stride behind and out to the side.', 'Weight even, back heel lifted.', 'Knees soft. You should be able to move in any direction at once.'], try: [['1'], ['1', '1']] },
      { id: 'guard', name: 'The guard', figure: ['guard', '1', 'guard'], points: ['Gloves at your cheekbones, chin tucked behind the lead shoulder.', 'Elbows cover the ribs.', 'After every punch the hand goes straight back there.'], try: [['1'], ['1', '2']] },
      { id: 'jab', name: 'The jab (1)', figure: ['1'], points: ['Straight from the chin. The elbow does not lift.', 'Turn the palm down as the arm reaches full length.', 'Bring it back faster than it went.'], try: [['1'], ['1', '1']] },
      { id: 'cross', name: 'The cross (2)', figure: ['2'], points: ['Push off the back foot and let the heel spin out.', 'The hip turns, then the hand goes.', 'Lead hand stays on the chin.'], try: [['2'], ['1', '2']] },
      { id: 'hook', name: 'The lead hook (3)', figure: ['3'], points: ['Elbow comes up level with the fist.', 'The arm stays bent. Your body swings it.', 'Turn the lead foot as if putting out a match.'], try: [['3'], ['2', '3']] },
      { id: 'upper', name: 'The uppercuts (5 and 6)', figure: ['5', '6'], points: ['Dip the knees, not just the hand.', 'Drive up through the middle, palm facing you.', 'Short path. No big wind-up.'], try: [['6'], ['5', '2']] }] },
    { id: 'feet', name: 'Footwork', lessons: [
      { id: 'step', name: 'Step and slide', figure: ['step'], points: ['The foot nearest your target moves first.', 'The other foot slides the same distance.', 'You should finish in the stance you started in.'], try: [['1'], ['1', '1']] },
      { id: 'pivot', name: 'The pivot', figure: ['pivot'], points: ['Plant the ball of the lead foot.', 'Swing the back foot around behind you.', 'You are now at an angle and they are still facing the old one.'], try: [['3'], ['1', '2', '3']] },
      { id: 'diamond', name: 'The diamond step', figure: ['DF', 'DB', 'DL', 'DR'], points: ['Picture a diamond on the floor with you in the middle. Front, back, left, right.', 'One foot goes to the point, the body lands over it, then you push straight home.', 'Stay on the balls of your feet and never let them cross.'], try: [['1', '1'], ['1', '2']] }] },
    { id: 'defence', name: 'Defence', lessons: [
      { id: 'slip', name: 'Slipping', figure: ['SL', 'SR'], points: ['Move your head just outside the line of the punch.', 'Bend at the knees and turn the shoulders.', 'Eyes stay on them the whole time.'], try: [['SL'], ['SR']], mode: 'defence' },
      { id: 'duck', name: 'Ducking', figure: ['D'], points: ['Drop by bending the knees, back straight.', 'Hands stay up as you go down.', 'Come up ready to punch.'], try: [['D'], ['D', '2']] },
      { id: 'counter', name: 'Slip and counter', figure: ['SL', '2', '3'], points: ['A slip loads the hip on that side.', 'Throw the punch as you come back up.', 'Two punches, then get out.'], try: [['SL', '2'], ['SL', '2', '3']] }] },
    { id: 'styles', name: 'Fighting styles', lessons: [
      { id: 'outboxer', name: 'Out-boxer', figure: ['1', 'step', '1', '2'], points: ['Win from range. The jab does most of the work.', 'Hit, then step out before the answer comes.', 'Suits long arms and good legs.'], try: [['1', '1'], ['1', '1', '2'], ['1', '2']] },
      { id: 'swarmer', name: 'Swarmer', figure: ['D', '3', '6', '3'], points: ['Get inside and stay there.', 'Duck in, work body and head in bunches.', 'Needs a big engine and a tight guard.'], try: [['D', '3', '2'], ['6', '3', '2'], ['3', '4', '3']] },
      { id: 'counterpuncher', name: 'Counter-puncher', figure: ['SR', '2', '3'], points: ['Make them miss, then make them pay.', 'Patience first. Let them lead.', 'Slip, punch, reset.'], try: [['SL', '2'], ['SR', '3', '2'], ['D', '2']] },
      { id: 'puncher', name: 'Puncher', figure: ['1', '2', '3'], points: ['Fewer punches, each with full weight.', 'Feet set before you throw.', 'The jab is there to line up the cross.'], try: [['1', '2'], ['2', '3'], ['2', '3', '2']] }] }
  ];
  function lessonById(id) {
    for (var i = 0; i < COURSES.length; i++) for (var j = 0; j < COURSES[i].lessons.length; j++) if (COURSES[i].lessons[j].id === id) return COURSES[i].lessons[j];
    return null;
  }

  /* ------------------------------------------------ the day's plan and progress */
  function dayKey(now, tzMin) { return Math.floor((now - (tzMin || 0) * MINUTE) / DAY); } // tzMin as Date#getTimezoneOffset

  function dailyPlan(opts) {
    var day = dayKey(opts.now, opts.tz), seed = 'day' + day, level = opts.level, weak = opts.focus && FAULTS[opts.focus] ? opts.focus : null;
    var all = []; COURSES.forEach(function (c) { c.lessons.forEach(function (l) { all.push(l.id); }); });
    var todo = all.filter(function (id) { return (opts.learned || []).indexOf(id) < 0; });
    var main = ['callouts', 'repeat', 'beat', 'defence'][day % 4], mins = [2, 2, 3][level - 1];
    return { day: day, steps: [
      { id: 'warmup', kind: 'guided', name: 'Warm-up', detail: '4 moves', items: guided('warmup', 4, 30, seed), ms: 2 * MINUTE },
      { id: 'lesson', kind: 'lesson', name: lessonById(todo[0] || all[day % all.length]).name, detail: 'Lesson', lesson: todo[0] || all[day % all.length], ms: 2 * MINUTE },
      { id: 'drill', kind: 'session', name: weak ? 'Fix: ' + FAULTS[weak].name.toLowerCase() : 'Combo of the day', detail: '1 round', mode: 'repeat', rounds: 1, ms: 2 * MINUTE, roundMs: 2 * MINUTE,
        combos: [weak ? FAULTS[weak].drill : pick(combosFor(level), seed).moves], focus: weak },
      { id: 'main', kind: 'session', name: MODES[main].name, detail: (level + 1) + ' rounds', mode: main, rounds: level + 1, roundMs: mins * MINUTE, ms: (level + 1) * mins * MINUTE + level * 45 * SECOND },
      { id: 'stretch', kind: 'guided', name: 'Stretch', detail: '4 holds', items: guided('stretch', 4, 30, seed), ms: 2 * MINUTE }] };
  }
  var MODES = {
    callouts: { name: 'Callouts', line: 'Hear the combo, throw the combo.' },
    repeat: { name: 'Watch and repeat', line: 'See it thrown, then throw it back.' },
    beat: { name: 'On the beat', line: 'One punch per beat. Stay in time.' },
    defence: { name: 'Head movement', line: 'Slip and duck when you are told.' },
    free: { name: 'Free round', line: 'Shadow box. Your corner only speaks to fix form.' }
  };

  function streak(stamps, now, tz) {
    var days = {}; stamps.forEach(function (s) { days[dayKey(s, tz)] = 1; });
    var d = dayKey(now, tz), n = 0; if (!days[d]) d--; // today is not lost until it is over
    while (days[d]) { n++; d--; } return n;
  }
  function summary(sessions, now, tz) {
    var today = dayKey(now, tz), week = [], faults = {}, punches = 0, scored = [];
    for (var i = 6; i >= 0; i--) week.push({ day: today - i, ms: 0 });
    sessions.forEach(function (s) {
      var ago = today - dayKey(s.ts, tz); if (ago >= 0 && ago < 7) week[6 - ago].ms += s.ms || 0;
      punches += s.punches || 0; if (typeof s.score === 'number') scored.push({ ts: s.ts, score: s.score });
      if (ago < 14) for (var f in s.faults || {}) faults[f] = (faults[f] || 0) + s.faults[f];
    });
    return { week: week, punches: punches, scores: scored.sort(function (a, b) { return a.ts - b.ts; }),
      faults: faults, focus: topFaults(faults, 1)[0] || null, streak: streak(sessions.map(function (s) { return s.ts; }), now, tz) };
  }
  /** Training days done in the last seven, against the target you set. */
  function weekDays(sessions, now, tz) {
    var t = dayKey(now, tz), d = {}; sessions.forEach(function (s) { var k = dayKey(s.ts, tz); if (t - k >= 0 && t - k < 7) d[k] = 1; });
    return Object.keys(d).length;
  }
  function median(a) { if (!a.length) return null; var b = a.slice().sort(function (x, y) { return x - y; }), m = b.length >> 1; return Math.round(b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2); }
  function longestStreak(stamps, tz) {
    var k = {}, best = 0; stamps.forEach(function (s) { k[dayKey(s, tz)] = 1; });
    for (var d in k) { if (k[d - 1]) continue; var n = 1; while (k[+d + n]) n++; best = Math.max(best, n); } return best;
  }
  /** Each has a value and a target, so the page can show how close you are. */
  function achievements(sessions, learned, tz) {
    var sum = function (f) { return sessions.reduce(function (a, s) { return a + (f(s) || 0); }, 0); };
    var best = Math.max.apply(null, [0].concat(sessions.map(function (s) { return s.score || 0; })));
    var fast = sessions.map(function (s) { return s.react; }).filter(Boolean), quick = fast.length ? Math.min.apply(null, fast) : null;
    var run = longestStreak(sessions.map(function (s) { return s.ts; }), tz), total = 0; COURSES.forEach(function (c) { total += c.lessons.length; });
    return [
      ['First bell', 'Finish a session', sessions.length, 1], ['Ten rounds', 'Box ten rounds', sum(function (s) { return s.rounds; }), 10],
      ['Hundred rounds', 'Box a hundred rounds', sum(function (s) { return s.rounds; }), 100], ['Thousand punches', 'Throw 1,000 punches on camera', sum(function (s) { return s.punches; }), 1000],
      ['Three in a row', 'Train three days running', run, 3], ['Full week', 'Train seven days running', run, 7], ['Clean work', 'Score 85 or more', best, 85],
      ['Quick head', 'Move within 0.9 seconds of the call', quick && quick <= 900 ? 1 : 0, 1], ['Student', 'Finish every lesson', learned.length, total]
    ].map(function (a) { return { name: a[0], how: a[1], value: Math.min(a[2], a[3]), target: a[3], got: a[2] >= a[3] }; });
  }
  function clock(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  /** Is the whole boxer in shot? Uses 0..1 image landmarks. */
  function framing(img) {
    if (!img) return { ok: false, tip: 'Step into view' };
    var v = function (i) { return (img[i].visibility === undefined ? 1 : img[i].visibility) > 0.5 && img[i].x > 0 && img[i].x < 1 && img[i].y > 0 && img[i].y < 1; };
    if (!v(0) || !v(11) || !v(12)) return { ok: false, tip: 'Get your head and shoulders in view' };
    if (!v(27) || !v(28)) return { ok: false, tip: 'Step back until your feet show', upper: true };
    if (Math.max(img[27].y, img[28].y) - img[0].y < 0.35) return { ok: false, tip: 'Come a little closer' };
    return { ok: true, tip: 'Good. Hold it there' };
  }

  var api = { SECOND: SECOND, MINUTE: MINUTE, HOUR: HOUR, DAY: DAY, LM: LM, BONES: BONES, MOVES: MOVES, COMBOS: COMBOS, LEVELS: LEVELS, KEYS: KEYS, GUARD: GUARD,
    FAULTS: FAULTS, STANCE_FAULTS: STANCE_FAULTS, PRAISE: PRAISE, COURSES: COURSES, MODES: MODES, hash: hash, pick: pick, sayCombo: sayCombo, combosFor: combosFor,
    figure: figure, moveParams: moveParams, comboPose: comboPose, comboMs: comboMs, project: project, posture: posture, createTracker: createTracker, createCoach: createCoach,
    calloutPlan: calloutPlan, defencePlan: defencePlan, beatPlan: beatPlan, judgeBeat: judgeBeat, createMatcher: createMatcher, roundScore: roundScore,
    countPunches: countPunches, topFaults: topFaults, guided: guided, lessonById: lessonById, dayKey: dayKey, dailyPlan: dailyPlan, streak: streak, summary: summary, weekDays: weekDays, median: median, achievements: achievements, clock: clock, framing: framing };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CornermanEngine = api;
})(typeof self !== 'undefined' ? self : this);
