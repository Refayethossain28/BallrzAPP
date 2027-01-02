/**
 * Cornerman motion: how the 3D fighter moves. Pure maths, no DOM, no WebGL.
 *
 * World space is metres: x to the boxer's left, y UP, z forward towards the
 * bag; the floor is y = 0. Everything is written for an orthodox boxer and a
 * southpaw is shown by mirroring the finished picture.
 *
 * A move is a few key poses. What makes it read as a punch is the timing:
 * the hips start first, then the chest, then the hand; the hand accelerates
 * into the target, stops dead, and comes back slower than it went.
 */
(function (root) {
  'use strict';

  /* ------------------------------------------------ vectors and 3x3 matrices (row-major) */
  function v3(x, y, z) { return [x, y, z]; }
  function add(a, b, k) { k = k === undefined ? 1 : k; return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function len(a) { return Math.sqrt(dot(a, a)); }
  function unit(a) { var l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function mix(a, b, t) { return Array.isArray(a) ? a.map(function (v, i) { return v + (b[i] - v) * t; }) : a + (b - a) * t; }
  function mul(A, B) { var o = []; for (var r = 0; r < 3; r++) for (var c = 0; c < 3; c++) o.push(A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]); return o; }
  function app(A, v) { return [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]]; }
  function tr(A) { return [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]]; }
  var RAD = Math.PI / 180;
  function rx(d) { var c = Math.cos(d * RAD), s = Math.sin(d * RAD); return [1, 0, 0, 0, c, -s, 0, s, c]; }   // + tips forward
  function ry(d) { var c = Math.cos(d * RAD), s = Math.sin(d * RAD); return [c, 0, s, 0, 1, 0, -s, 0, c]; }   // + turns to the left
  function rz(d) { var c = Math.cos(d * RAD), s = Math.sin(d * RAD); return [c, -s, 0, s, c, 0, 0, 0, 1]; }
  /** Frame with its first axis along d and its second as close to `up` as it can be. */
  function frame(d, up) { var a = unit(d), b = unit(add(up, a, -dot(up, a))), c = cross(a, b); return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]]; }
  function turn(d0, u0, d1, u1) { return mul(frame(d1, u1), tr(frame(d0, u0))); }
  function axisAngle(a, t) { var c = Math.cos(t), s = Math.sin(t), k = 1 - c, x = a[0], y = a[1], z = a[2]; return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k]; }

  /* ------------------------------------------------ poses */
  // hip/chest: yaw in degrees (negative = turned side-on). L is the lead hand, R the rear.
  // L/R: wrist, carried along by the chest. Lt/Rt: a point on the target, used as La/Ra goes to 1.
  // Lp/Rp: where the elbow points. Lq/Rq: where the palm faces.
  // Lf/Rf: ball of the foot [x, z, lift, yaw, heel angle].
  var GUARD = {
    pel: [-0.01, -0.085, 0.0], hip: -44, chest: -40, lean: 13, side: 0, nod: 14, look: -4, tilt: 0,
    L: [0.115, 1.465, 0.44], Lt: [0.03, 1.47, 0.95], La: 0, Lp: [0.35, -1, 0.05], Lq: [-0.75, -0.1, -0.65],
    R: [-0.05, 1.445, 0.275], Rt: [0, 1.46, 0.95], Ra: 0, Rp: [-0.45, -1, 0.0], Rq: [0.8, -0.1, -0.5],
    Lf: [0.10, 0.34, 0, -22, 2], Rf: [-0.15, -0.30, 0, -52, 30], ropes: 0
  };
  var STRAIGHT = [0, -1, 0], UNDER = [0, 0.15, -1];
  var HIT = 'hit', LOAD = 'load', BACK = 'back';
  // [time ms, easing into it, overrides of GUARD]. ms and strike match the engine's timing.
  var MOVES = {
    '1': { ms: 460, strike: 190, hand: 'L', power: 0.7, keys: [
      [70, LOAD, { pel: [-0.01, -0.10, 0.02], chest: -37, L: [0.10, 1.47, 0.39] }],
      [190, HIT, { pel: [0.0, -0.10, 0.11], hip: -52, chest: -66, lean: 15, La: 1, Lp: [0.6, -0.8, 0], Lq: STRAIGHT, Lf: [0.10, 0.37, 0, -22, 0], Rf: [-0.15, -0.28, 0, -50, 40] }],
      [225, HIT, { pel: [0.0, -0.10, 0.12], hip: -52, chest: -67, lean: 15, La: 1, Lp: [0.6, -0.8, 0], Lq: STRAIGHT, Lf: [0.10, 0.37, 0, -22, 0], Rf: [-0.15, -0.28, 0, -50, 40] }]] },
    '1b': { ms: 560, strike: 240, hand: 'L', power: 0.7, keys: [
      [90, LOAD, { pel: [0, -0.18, 0.05], chest: -38, lean: 20 }],
      [240, HIT, { pel: [0.01, -0.30, 0.03], hip: -54, chest: -66, lean: 27, nod: 2, La: 1, Lt: [0.03, 1.10, 0.95], Lp: [0.6, -0.8, 0], Lq: STRAIGHT, Lf: [0.10, 0.46, 0, -18, 0], Rf: [-0.15, -0.28, 0, -46, 52] }],
      [280, HIT, { pel: [0.01, -0.30, 0.04], hip: -54, chest: -67, lean: 27, nod: 2, La: 1, Lt: [0.03, 1.10, 0.95], Lp: [0.6, -0.8, 0], Lq: STRAIGHT, Lf: [0.10, 0.46, 0, -18, 0], Rf: [-0.15, -0.28, 0, -46, 52] }]] },
    '2': { ms: 520, strike: 220, hand: 'R', power: 1, keys: [
      [80, LOAD, { pel: [-0.03, -0.11, -0.01], hip: -46, chest: -48, lean: 13 }],
      [220, HIT, { pel: [0.03, -0.12, 0.14], hip: 8, chest: 26, lean: 19, side: 5, look: 0, L: [0.13, 1.50, 0.33], Ra: 1, Rp: [-0.6, -0.8, 0], Rq: STRAIGHT, Rf: [-0.14, -0.27, 0, -12, 58] }],
      [260, HIT, { pel: [0.03, -0.12, 0.15], hip: 9, chest: 28, lean: 19, side: 5, look: 0, L: [0.13, 1.50, 0.33], Ra: 1, Rp: [-0.6, -0.8, 0], Rq: STRAIGHT, Rf: [-0.14, -0.27, 0, -10, 58] }]] },
    '2b': { ms: 600, strike: 260, hand: 'R', power: 1, keys: [
      [100, LOAD, { pel: [-0.03, -0.20, 0.02], chest: -48, lean: 20 }],
      [260, HIT, { pel: [0.03, -0.32, 0.10], hip: 8, chest: 26, lean: 29, nod: 0, look: 0, L: [0.13, 1.50, 0.33], Ra: 1, Rt: [0, 1.08, 0.95], Rp: [-0.6, -0.8, 0], Rq: STRAIGHT, Lf: [0.11, 0.44, 0, -16, 0], Rf: [-0.14, -0.27, 0, -10, 64] }],
      [300, HIT, { pel: [0.03, -0.32, 0.11], hip: 9, chest: 27, lean: 29, nod: 0, look: 0, L: [0.13, 1.50, 0.33], Ra: 1, Rt: [0, 1.08, 0.95], Rp: [-0.6, -0.8, 0], Rq: STRAIGHT, Lf: [0.11, 0.44, 0, -16, 0], Rf: [-0.14, -0.27, 0, -10, 64] }]] },
    '3': { ms: 600, strike: 280, hand: 'L', power: 0.95, keys: [
      [150, LOAD, { pel: [0.05, -0.15, 0.10], hip: -20, chest: -8, lean: 14, side: -6, L: [0.25, 1.44, 0.26], Lp: [1, -0.45, -0.3], Lf: [0.12, 0.44, 0, -14, 0] }],
      [280, HIT, { pel: [0.0, -0.10, 0.24], hip: -74, chest: -92, lean: 11, side: 2, look: -8, La: 1, Lt: [0.07, 1.46, 0.89], Lp: [1, 0.16, -0.55], Lq: [-0.35, -0.9, -0.2], Lf: [0.12, 0.44, 0, -72, 24], Rf: [-0.15, -0.26, 0, -62, 30] }],
      [330, HIT, { pel: [0.0, -0.10, 0.24], hip: -77, chest: -98, lean: 11, side: 2, look: -8, La: 1, Lt: [0.02, 1.46, 0.89], Lp: [1, 0.16, -0.55], Lq: [-0.35, -0.9, -0.2], Lf: [0.12, 0.44, 0, -76, 26], Rf: [-0.15, -0.26, 0, -62, 30] }]] },
    '4': { ms: 620, strike: 290, hand: 'R', power: 1, keys: [
      [150, LOAD, { pel: [-0.05, -0.14, 0.08], hip: -52, chest: -58, side: 5, R: [-0.24, 1.43, 0.10], Rp: [-1, -0.45, -0.3], Lf: [0.11, 0.42, 0, -20, 0] }],
      [290, HIT, { pel: [0.04, -0.12, 0.27], hip: 22, chest: 48, lean: 15, side: 4, look: 4, L: [0.14, 1.50, 0.33], Ra: 1, Rt: [-0.05, 1.46, 0.89], Rp: [-1, 0.16, -0.5], Rq: [0.35, -0.9, -0.2], Lf: [0.11, 0.42, 0, -16, 0], Rf: [-0.13, -0.20, 0, 8, 60] }],
      [335, HIT, { pel: [0.04, -0.12, 0.27], hip: 25, chest: 54, lean: 15, side: 4, look: 4, L: [0.14, 1.50, 0.33], Ra: 1, Rt: [0, 1.46, 0.89], Rp: [-1, 0.16, -0.5], Rq: [0.35, -0.9, -0.2], Lf: [0.11, 0.42, 0, -16, 0], Rf: [-0.13, -0.20, 0, 10, 60] }]] },
    '5': { ms: 620, strike: 300, hand: 'L', power: 0.85, keys: [
      [160, LOAD, { pel: [0.05, -0.23, 0.10], hip: -24, chest: -14, lean: 20, side: -12, nod: 4, L: [0.17, 1.20, 0.27], Lp: [0.3, -0.6, -1], Lq: UNDER, Lf: [0.11, 0.42, 0, -16, 0] }],
      [300, HIT, { pel: [0.0, -0.03, 0.26], hip: -66, chest: -78, lean: 9, side: 4, nod: 12, La: 1, Lt: [0.05, 1.41, 0.95], Lp: [0.25, -1, -0.1], Lq: UNDER, Lf: [0.11, 0.42, 0, -48, 30], Rf: [-0.15, -0.20, 0, -56, 34] }],
      [350, HIT, { pel: [0.0, -0.02, 0.26], hip: -68, chest: -82, lean: 8, side: 4, nod: 12, La: 1, Lt: [0.05, 1.48, 0.95], Lp: [0.25, -1, -0.1], Lq: UNDER, Lf: [0.11, 0.42, 0, -50, 32], Rf: [-0.15, -0.20, 0, -56, 34] }]] },
    '6': { ms: 640, strike: 310, hand: 'R', power: 1, keys: [
      [160, LOAD, { pel: [-0.05, -0.23, 0.06], hip: -50, chest: -54, lean: 19, side: 11, nod: 4, R: [-0.16, 1.18, 0.15], Rp: [-0.3, -0.6, -1], Rq: UNDER, Lf: [0.11, 0.42, 0, -20, 0] }],
      [310, HIT, { pel: [0.03, -0.05, 0.28], hip: 18, chest: 34, lean: 6, side: 0, nod: 12, look: 2, L: [0.14, 1.50, 0.33], Ra: 1, Rt: [-0.02, 1.40, 0.95], Rp: [-0.25, -1, -0.1], Rq: UNDER, Lf: [0.11, 0.42, 0, -16, 0], Rf: [-0.13, -0.18, 0, 4, 60] }],
      [360, HIT, { pel: [0.03, -0.04, 0.28], hip: 20, chest: 38, lean: 5, side: 0, nod: 12, look: 2, L: [0.14, 1.50, 0.33], Ra: 1, Rt: [-0.02, 1.47, 0.95], Rp: [-0.25, -1, -0.1], Rq: UNDER, Lf: [0.11, 0.42, 0, -16, 0], Rf: [-0.13, -0.18, 0, 6, 60] }]] },
    'SL': { ms: 620, strike: 260, keys: [[260, BACK, { pel: [0.09, -0.19, 0.06], hip: -30, chest: -18, lean: 20, side: -19, tilt: -8, nod: 6 }], [330, BACK, { pel: [0.09, -0.19, 0.06], hip: -30, chest: -18, lean: 20, side: -19, tilt: -8, nod: 6 }]] },
    'SR': { ms: 620, strike: 260, keys: [[260, BACK, { pel: [-0.10, -0.19, 0.0], hip: -54, chest: -64, lean: 20, side: 20, tilt: 8, nod: 6, Rf: [-0.15, -0.30, 0, -52, 14] }], [330, BACK, { pel: [-0.10, -0.19, 0.0], hip: -54, chest: -64, lean: 20, side: 20, tilt: 8, nod: 6, Rf: [-0.15, -0.30, 0, -52, 14] }]] },
    'D': { ms: 760, strike: 330, keys: [[330, BACK, { pel: [-0.01, -0.40, -0.02], lean: 30, nod: -4, Rf: [-0.15, -0.30, 0, -46, 52] }], [420, BACK, { pel: [-0.01, -0.40, -0.02], lean: 30, nod: -4, Rf: [-0.15, -0.30, 0, -46, 52] }]] },
    'step': { ms: 900, strike: 300, keys: [
      [150, BACK, { pel: [0, -0.10, 0.06], Lf: [0.10, 0.46, 0.05, -20, -8], Rf: [-0.15, -0.30, 0, -50, 46] }], [300, BACK, { pel: [0, -0.12, 0.15], Lf: [0.10, 0.56, 0, -20, 0], Rf: [-0.15, -0.30, 0, -48, 54] }],
      [450, BACK, { pel: [0, -0.09, 0.20], Lf: [0.10, 0.56, 0, -20, 0], Rf: [-0.15, -0.16, 0.03, -50, 40] }], [600, BACK, { pel: [0, -0.085, 0.20], Lf: [0.10, 0.56, 0, -20, 0], Rf: [-0.15, -0.08, 0, -52, 30] }]] },
    'pivot': { ms: 1100, strike: 450, keys: [
      [140, BACK, { pel: [0.03, -0.10, 0.10], Rf: [-0.15, -0.26, 0.03, -52, 36] }],
      [450, BACK, { pel: [-0.12, -0.10, 0.10], hip: -98, chest: -92, look: -56, Lf: [0.10, 0.34, 0, -74, 10], Rf: [0.36, -0.10, 0.02, -104, 34], L: [-0.30, 1.465, 0.34], R: [-0.256, 1.445, 0.11], Lp: [0.15, -1, 0.32], Rp: [-0.25, -1, -0.37], Lq: [-0.9, -0.1, 0.3], Rq: [0.3, -0.1, -0.9] }],
      [700, BACK, { pel: [-0.12, -0.085, 0.10], hip: -98, chest: -92, look: -56, Lf: [0.10, 0.34, 0, -74, 2], Rf: [0.36, -0.10, 0, -104, 30], L: [-0.30, 1.465, 0.34], R: [-0.256, 1.445, 0.11], Lp: [0.15, -1, 0.32], Rp: [-0.25, -1, -0.37], Lq: [-0.9, -0.1, 0.3], Rq: [0.3, -0.1, -0.9] }]] },
    'guard': { ms: 1400, strike: 700, keys: [] }
  };

  /* Footwork on a diamond: stand in the middle, step to a point and back. Hands
     ride low and loose, the free foot leaves the floor, the body lands late. */
  var NEUTRAL = { pel: [0, -0.07, 0], hip: -6, chest: -4, lean: 8, nod: 16, look: 0, L: [0.27, 1.16, 0.26], R: [-0.27, 1.14, 0.24], Lp: [0.8, -0.2, -1], Rp: [-0.8, -0.2, -1], Lq: [-0.9, 0, -0.3], Rq: [0.9, 0, -0.3],
    Lf: [0.13, 0.05, 0, 10, 12], Rf: [-0.13, -0.04, 0, -12, 14], ropes: 1 };
  function point(to, name, yaw) { // out on one foot, the other follows through the air, and home again
    var x = to[0], z = to[1], left = x > 0 || (x === 0 && z > 0), A = left ? 'Lf' : 'Rf', B = left ? 'Rf' : 'Lf', s = left ? 1 : -1, n = function (o) { var r = {}; for (var k in NEUTRAL) r[k] = NEUTRAL[k]; for (k in o) r[k] = o[k]; return r; };
    var air = {}, land = {}, sit = {}, back = {};
    air.pel = [x * 0.35, -0.05, z * 0.35]; air[A] = [s * 0.13 + x * 0.6, z * 0.6, 0.11, yaw + s * 8, 24]; air[B] = [-s * 0.13, NEUTRAL[B][1], 0, -s * 10 + yaw * 0.5, 44]; air.hip = yaw * 0.5; air.chest = yaw * 0.25;
    land.pel = [x * 0.72, -0.16, z * 0.74]; land[A] = [s * 0.05 + x, z, 0, yaw + s * 8, 0]; land[B] = [-s * 0.11 + x * 0.28, z * 0.25 - Math.abs(x) * 0.12, 0, yaw * 0.7 - s * 14, 50]; land.hip = yaw * 0.9; land.chest = yaw * 0.7; land.look = yaw * 0.5; land.lean = 13;
    land.L = [0.25, 1.22, 0.30]; land.R = [-0.25, 1.20, 0.30];
    for (var k in land) sit[k] = land[k]; sit.pel = [x * 0.76, -0.13, z * 0.78];
    back.pel = [x * 0.3, -0.05, z * 0.3]; back[A] = [s * 0.13 + x * 0.4, z * 0.4, 0.09, yaw * 0.4 + s * 10, 30]; back[B] = [-s * 0.13, NEUTRAL[B][1], 0, -s * 12, 20]; back.hip = yaw * 0.4;
    return { ms: 1200, strike: 380, foot: name, keys: [[0, BACK, n({})], [190, BACK, n(air)], [380, LOAD, n(land)], [600, BACK, n(sit)], [800, BACK, n(back)], [980, LOAD, n({ pel: [0, -0.11, 0] })], [1200, BACK, n({})]] };
  }
  MOVES.DF = point([0, 0.46], 'front', 0); MOVES.DB = point([0, -0.46], 'back', 0);
  MOVES.DL = point([0.52, 0.02], 'left', 34); MOVES.DR = point([-0.52, 0.02], 'right', -34);
  var POINTS = { front: [0, 0.46], left: [0.52, 0.02], back: [0, -0.46], right: [-0.52, 0.02] };

  var EASE = {
    hit: function (u) { return u * u * (0.35 + 0.65 * u); },                 // accelerate into the target
    load: function (u) { return 1 - (1 - u) * (1 - u); },
    back: function (u) { return u * u * (3 - 2 * u); }
  };
  // How far ahead of the hand each part of the body runs, in ms.
  var AHEAD = { pel: 45, hip: 50, Lf: 45, Rf: 45, chest: 22, lean: 25, side: 25, nod: -25, look: -25, tilt: -25 };
  function track(mv, ch, t) {
    var k = mv.keys, prev = [0, BACK, {}], g = GUARD[ch];
    var val = function (p) { return p[2][ch] === undefined ? g : p[2][ch]; };
    if (!k.length || t <= 0) return k.length && k[0][0] === 0 ? val(k[0]) : g;
    for (var i = 0; i <= k.length; i++) {
      var next = i < k.length ? k[i] : [mv.ms, BACK, k[0][0] === 0 ? k[0][2] : {}];
      if (next[0] === 0) { prev = next; continue; }
      if (t <= next[0]) return mix(val(prev), val(next), next[0] === prev[0] ? 1 : EASE[next[1]]((t - prev[0]) / (next[0] - prev[0])));
      prev = next;
    }
    return val(prev);
  }
  /** Key pose `t` ms into one move, with the body parts firing in order. */
  function keyPose(code, t) {
    var mv = MOVES[code] || MOVES.guard, p = {};
    for (var ch in GUARD) {
      var a = AHEAD[ch] || 0, fade = Math.max(0, Math.min(1, t / 90, (mv.ms - t) / 90)); // no jump at either end
      p[ch] = track(mv, ch, t <= 0 || t >= mv.ms ? t : t + a * fade);
    }
    return p;
  }

  /** Where a list of moves has got to. gap = ms between moves; loop = ms of rest at the end, or null to play once. */
  function locate(moves, t, gap, loop) {
    var total = moves.reduce(function (s, m) { return s + MOVES[m].ms + gap; }, 0) - gap + (loop || 0), at = loop === null || loop === undefined ? t : ((t % total) + total) % total, s = 0, hits = [], cur = null;
    moves.forEach(function (m, i) {
      if (at >= s && at < s + MOVES[m].ms) cur = { code: m, index: i, t: at - s };
      if (MOVES[m].hand) { var h = s + MOVES[m].strike; hits.push({ code: m, index: i, ago: at - h }); if (loop !== null && loop !== undefined) for (var n = 1; n < 4; n++) hits.push({ code: m, index: i, ago: at - h + total * n }); }
      s += MOVES[m].ms + gap;
    });
    return { cur: cur, hits: hits.filter(function (h) { return h.ago >= 0; }), at: at, total: total };
  }

  /** The heavy bag: a damped pendulum kicked by every hit so far. Radians, + is away from the boxer. */
  function bagSwing(hits) {
    return hits.reduce(function (a, h) { var s = h.ago / 1000, p = MOVES[h.code].power; return a + 0.075 * p * Math.exp(-s / 0.9) * Math.sin(2 * Math.PI * 0.62 * s); }, 0);
  }

  /** Full pose at a moment. `clock` runs the breathing and bounce; `drop` (0..1) lets the rear hand sag. */
  function pose(moves, t, o) {
    o = o || {}; var w = locate(moves, t, o.gap || 0, o.loop), idleFoot = moves.some(function (m) { return MOVES[m].foot; });
    var p = w.cur ? keyPose(w.cur.code, w.cur.t) : keyPose(idleFoot ? 'DF' : 'guard', 0), c = o.clock === undefined ? t : o.clock;
    // a boxer is never still: a small bounce off the balls of the feet, with the hands a beat behind
    var calm = w.cur && MOVES[w.cur.code].hand ? 0.35 : 1, b = 2 * Math.PI * c / 900;
    p.pel = add(p.pel, [0.008 * Math.sin(b / 2), 0.013 * Math.sin(b) * calm, 0.012 * Math.sin(b / 2 + 0.6) * calm]);
    p.Rf = p.Rf.slice(); p.Rf[4] += 5 * Math.sin(b) * calm; p.chest += 1.5 * Math.sin(b / 2 + 1) * calm; p.lean += 0.8 * Math.sin(b / 4);
    p.L = add(p.L, [0, 0.007 * Math.sin(b - 0.9) * calm, 0.008 * Math.sin(b / 2 - 0.5) * calm]); p.R = add(p.R, [0, 0.006 * Math.sin(b - 1.2) * calm, 0]);
    if (o.drop) { p.R = add(p.R, [-0.05, -0.30, -0.02], o.drop); }
    return { p: p, where: w };
  }

  /* ------------------------------------------------ from pose to skeleton */
  function limb(a, b, l1, l2, pole) {
    var d = sub(b, a), L = len(d), u = unit(d), r = Math.min(L, (l1 + l2) * 0.998), k = (l1 * l1 - l2 * l2 + r * r) / (2 * r), s = unit(add(pole, u, -dot(pole, u)));
    return { mid: add(add(a, u, k), s, Math.sqrt(Math.max(0, l1 * l1 - k * k))), end: add(a, u, r), stretch: L / (l1 + l2), pole: s };
  }
  /** rig = {bones, heads, extra} from fighter.bin. Returns bone -> {r: 3x3, p: position}. */
  function solve(rig, p) {
    var H = {}, out = {}; rig.bones.forEach(function (b, i) { H[b] = rig.heads[i]; });
    var tiltOf = function (k) { return mul(rx(p.lean * k), rz(p.side * k)); };
    var Rh = mul(tiltOf(0.45), ry(p.hip)), Rs = mul(tiltOf(0.8), ry((p.hip + p.chest) / 2)), Rc = mul(tiltOf(1), ry(p.chest));
    var drop = 0, hips, legs;
    var foot = function (s) { // plant the ball of the foot; the heel lifts around it
      var f = p[s + 'f'], yaw = ry(f[3]), R = mul(yaw, rx(f[4])), ball = [f[0], H['toe' + s][1] + f[2], f[1]];
      return { R: R, toe: f[4] > 0 && f[2] < 0.03 ? yaw : mul(yaw, rx(f[4] * 0.6)), ball: ball, ankle: add(ball, app(R, sub(H['foot' + s], H['toe' + s]))), yaw: f[3] };
    };
    var FL = foot('L'), FR = foot('R');
    for (var i = 0; i < 4; i++) { // if a leg can't reach, sit lower
      hips = add([H.hips[0] + p.pel[0], H.hips[1] + p.pel[1] - drop, p.pel[2]], [0, 0, 0]);
      legs = [['L', FL], ['R', FR]].map(function (e) {
        var s = e[0], a = add(hips, app(Rh, sub(H['thigh' + s], H.hips))), pole = app(ry(e[1].yaw * 0.75 + p.hip * 0.25 + (s === 'L' ? 6 : -6)), [0, 0.15, 1]);
        return { s: s, f: e[1], a: a, k: limb(a, e[1].ankle, len(sub(H['shin' + s], H['thigh' + s])), len(sub(H['foot' + s], H['shin' + s])), pole) };
      });
      var over = Math.max(legs[0].k.stretch, legs[1].k.stretch) - 0.985; if (over <= 0) break; drop += over * 0.95;
    }
    out.hips = { r: Rh, p: hips };
    legs.forEach(function (l) {
      var s = l.s, t0 = sub(H['shin' + s], H['thigh' + s]), t1 = sub(H['foot' + s], H['shin' + s]), z = [0, 0, 1];
      out['thigh' + s] = { r: turn(t0, z, sub(l.k.mid, l.a), l.k.pole), p: l.a }; out['shin' + s] = { r: turn(t1, z, sub(l.k.end, l.k.mid), l.k.pole), p: l.k.mid };
      out['foot' + s] = { r: l.f.R, p: l.k.end }; out['toe' + s] = { r: l.f.toe, p: add(l.k.end, app(l.f.R, sub(H['toe' + s], H['foot' + s]))) };
    });
    var at = function (par, b, R) { out[b] = { r: R, p: add(out[par].p, app(out[par].r, sub(H[b], H[par]))) }; };
    at('hips', 'spine', Rs); at('spine', 'chest', Rc);
    var Rhead = mul(mul(ry(p.look), rx(p.nod)), rz(p.tilt + p.side * 0.5));
    at('chest', 'neck', mul(mul(rx((p.lean + p.nod) * 0.55), rz(p.side * 0.75)), ry((p.chest * 0.45 + p.look * 0.55)))); at('neck', 'head', Rhead);
    // hands ride with the chest: how far has it moved from where it sits in guard?
    var gc = rig.guardChest || (rig.guardChest = [0, 0, 0], rig.guardChest = solve(rig, GUARD).chest.p), ride = p.ropes ? [out.chest.p[0], out.chest.p[1] - gc[1], out.chest.p[2]] : sub(out.chest.p, gc);
    ['L', 'R'].forEach(function (s) {
      var sg = s === 'L' ? 1 : -1, tgt = mix(add(p[s], ride), p[s + 't'], p[s + 'a']);
      var c = add(out.chest.p, app(Rc, sub(H['clav' + s], H.chest))), sh0 = add(c, app(Rc, sub(H['arm' + s], H['clav' + s]))), l1 = len(sub(H['fore' + s], H['arm' + s])), l2 = len(sub(H['hand' + s], H['fore' + s]));
      // the shoulder reaches with the punch and lifts to cover the chin
      var d = sub(tgt, sh0), ext = Math.min(1, len(d) / (l1 + l2)), sh1 = add(sh0, unit(d), 0.055 * ext * ext); sh1[1] += 0.03 * p[s + 'a'];
      var cd0 = sub(H['arm' + s], H['clav' + s]), cd1 = unit(sub(sh1, c)), sh = add(c, cd1, len(cd0)); out['clav' + s] = { r: turn(cd0, [0, 1, 0], cd1, app(Rc, [0, 1, 0])), p: c };
      var k = limb(sh, tgt, l1, l2, p[s + 'p']), a0 = sub(H['fore' + s], H['arm' + s]), f0 = sub(H['hand' + s], H['fore' + s]);
      var line = sub(H['hand' + s], H['arm' + s]), off = sub(a0, [line[0] * dot(a0, line) / dot(line, line), line[1] * dot(a0, line) / dot(line, line), line[2] * dot(a0, line) / dot(line, line)]), pole0 = len(off) > 0.008 ? off : [0, 0, -1];
      out['arm' + s] = { r: turn(a0, pole0, sub(k.mid, sh), k.pole), p: sh }; var Rf = turn(f0, pole0, sub(k.end, k.mid), k.pole); out['fore' + s] = { r: Rf, p: k.mid };
      var e = s.toLowerCase(), kn = sub(rig.extra[e + '-knuckle'], H['hand' + s]), palm = rig.extra[e + '-palm'], fd = unit(sub(k.end, k.mid));
      var q = p[s + 'q'], qp = add(q, fd, -dot(q, fd)); if (len(qp) < 0.05) qp = [-sg, 0, 0];
      var Rhand = turn(kn, palm, fd, qp); out['hand' + s] = { r: Rhand, p: k.end };
      // share the wrist's roll along the forearm
      var x0 = app(tr(Rf), fd), a = app(Rf, unit(add(palm, x0, -dot(palm, x0)))), b = unit(add(app(Rhand, palm), fd, -dot(app(Rhand, palm), fd))), ang = Math.atan2(dot(cross(a, b), fd), dot(a, b));
      out['twist' + s] = { r: mul(axisAngle(fd, ang * 0.55), Rf), p: k.mid };
    });
    return out;
  }

  var api = { GUARD: GUARD, MOVES: MOVES, POINTS: POINTS, keyPose: keyPose, locate: locate, bagSwing: bagSwing, pose: pose, solve: solve, math: { add: add, sub: sub, len: len, app: app, dot: dot } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CornermanMotion = api;
})(typeof self !== 'undefined' ? self : this);
