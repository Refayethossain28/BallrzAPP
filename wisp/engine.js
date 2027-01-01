/* engine.js — every rule of Wisp, the Wi-Fi motion sensor. Pure: no DOM, no
 * network, no clock (times are passed in), no Math.random (noise is hashed).
 *
 * Two halves that meet at one type, the CSI frame { t, seq, rssi, amp[52] }:
 *
 *   SENSE  parseLine → createDetector → push(frame) → presence, movement,
 *          breathing. This is what runs on a real ESP32's data.
 *   SAMPLE peopleAt → frameAt: a small multipath radio model of a room, so the
 *          sample scenes go through exactly the same detector as real hardware.
 */
(function (root) {
  'use strict';

  var TAU = Math.PI * 2;
  var N_SUB = 52;            // usable legacy-LTF subcarriers in a 20 MHz channel
  var RATE = 25;             // frames per second the firmware aims for
  var DEFAULT_FLOOR = 0.022; // movement score of a quiet room before calibration
  var SAMPLE_FLOOR = 0.0145; // the same figure for the simulated room, which is quieter

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
  function median(a) {
    if (!a.length) return 0;
    var s = a.slice().sort(function (x, y) { return x - y; });
    return s[s.length >> 1];
  }

  /* ---------- hashed noise (FNV-1a) ---------- */
  function hash01(a, b, c) {
    var h = 0x811c9dc5, v = [a | 0, b | 0, c | 0];
    for (var i = 0; i < 3; i++) {
      for (var s = 0; s < 32; s += 8) { h ^= (v[i] >>> s) & 255; h = Math.imul(h, 0x01000193); }
    }
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; // finalise: FNV alone is streaky
    return (h >>> 0) / 4294967296;
  }
  function gauss(a, b, c) {
    var u = Math.max(1e-9, hash01(a, b, c)), v = hash01(a, b, c + 7919);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }

  /* ---------- wire format: CSI,<seq>,<ms>,<rssi>,<52 × 3 hex digits> ----------
   * Each triple is amplitude × 16. Anything malformed returns null: a serial
   * port opened mid-line, boot messages and noise all look like that. */
  function parseLine(line) {
    var m = /^CSI,(\d{1,10}),(\d{1,10}),(-?\d{1,3}),([0-9a-fA-F]+)\s*$/.exec(String(line));
    if (!m || m[4].length !== N_SUB * 3) return null;
    var amp = [], sum = 0;
    for (var i = 0; i < N_SUB; i++) {
      var v = parseInt(m[4].substr(i * 3, 3), 16) / 16;
      amp.push(v); sum += v;
    }
    if (!sum) return null;
    return { seq: +m[1], t: +m[2], rssi: +m[3], amp: amp };
  }
  function formatLine(f) {
    return 'CSI,' + f.seq + ',' + Math.round(f.t) + ',' + Math.round(f.rssi) + ',' +
      f.amp.map(function (v) {
        return ('00' + clamp(Math.round(v * 16), 0, 4095).toString(16)).slice(-3);
      }).join('');
  }
  /* Serial data arrives in arbitrary pieces; keep the unfinished tail. */
  function splitLines(tail, chunk) {
    var parts = (tail + chunk).split('\n');
    var rest = parts.pop();
    return { lines: parts, tail: rest.length > 2048 ? '' : rest };
  }

  /* ---------- the detector ---------- */
  var ON = 1.5, OFF = 1.3;       // movement starts / stops, as multiples of the quiet floor
  var KEEP_MS = 30000;           // history kept for the breathing estimate
  var BREATH_MIN_MS = 14000;     // stillness needed before breathing is attempted
  var HOLD_MS = 20000;           // stay "present" this long after the last sign of life

  function createDetector(opts) {
    opts = opts || {};
    return {
      floor: opts.floor > 0 ? opts.floor : DEFAULT_FLOOR,
      calibrated: opts.floor > 0,
      frames: [], scores: [], score: 0, level: 0,
      moving: false, movingSince: null, stillSince: null, lastSign: null,
      present: false, breath: null, breathT: -Infinity, rssi: null, t: null,
      cal: null, stopArmed: false, stopped: false
    };
  }

  /* Start learning what "nobody here" looks like. Resolves inside push(). */
  function startCalibration(d, ms) { d.cal = { until: null, ms: ms || 10000, seen: [] }; }

  function restart(d) {
    var n = createDetector({ floor: d.calibrated ? d.floor : 0 });
    n.cal = d.cal && { until: null, ms: d.cal.ms, seen: [] };
    for (var k in n) d[k] = n[k];
  }

  /* How much the shape of the channel wobbled in the last second: the average
   * over subcarriers of (standard deviation of its normalised amplitude).
   * The slow per-packet gain of the receiver was already divided out. */
  function movementScore(frames) {
    var t = frames[frames.length - 1].t, i0 = frames.length - 1;
    while (i0 > 0 && t - frames[i0 - 1].t <= 1000) i0--;
    var n = frames.length - i0;
    if (n < 8) return null;
    var total = 0;
    for (var k = 0; k < N_SUB; k++) {
      var s = 0, q = 0;
      for (var i = i0; i < frames.length; i++) { var v = frames[i].a[k]; s += v; q += v * v; }
      s /= n;
      total += Math.sqrt(Math.max(0, q / n - s * s));
    }
    return total / N_SUB;
  }

  function push(d, f) {
    // a rebooted board restarts its clock, and a long gap makes old history useless
    if (d.t != null && (f.t < d.t || f.t - d.t > 5000)) restart(d);
    d.t = f.t;
    d.rssi = d.rssi == null ? f.rssi : d.rssi + (f.rssi - d.rssi) * 0.1;

    var mean = 0, k;
    for (k = 0; k < N_SUB; k++) mean += f.amp[k];
    mean = mean / N_SUB || 1;
    d.frames.push({ t: f.t, a: f.amp.map(function (v) { return v / mean; }) });
    while (d.frames.length && f.t - d.frames[0].t > KEEP_MS) d.frames.shift();

    var score = movementScore(d.frames);
    if (score == null) return d;
    d.score = score;
    d.level = score / d.floor;
    d.scores.push({ t: f.t, v: d.level });
    while (d.scores.length && f.t - d.scores[0].t > 60000) d.scores.shift();

    if (d.cal) {
      if (d.cal.until == null) d.cal.until = f.t + d.cal.ms;
      d.cal.seen.push(score);
      if (f.t >= d.cal.until) {
        d.floor = Math.max(0.002, median(d.cal.seen));
        d.calibrated = true; d.cal = null;
        d.moving = false; d.present = false; d.lastSign = null; d.movingSince = null;
        d.stillSince = f.t; d.stopArmed = false; d.stopped = false;
      }
      return d;
    }

    if (!d.moving && d.level > ON) {
      d.moving = true; d.movingSince = f.t; d.stopped = false; d.stopArmed = false;
    } else if (d.moving && d.level < OFF) {
      d.moving = false; d.stillSince = f.t;
      d.stopArmed = f.t - d.movingSince >= 3000; // real movement, not a blip
    }
    if (d.stillSince == null) d.stillSince = f.t;

    if (d.moving) { d.lastSign = f.t; d.breath = null; }
    else if (f.t - d.breathT >= 1000) {
      d.breathT = f.t;
      // skip the first second of stillness: the score window still holds movement
      d.breath = breathing(d.frames, d.stillSince + 1000);
      if (d.breath) d.lastSign = f.t;
    }
    d.present = d.lastSign != null && f.t - d.lastSign <= HOLD_MS;
    /* Movement that ends abruptly and stays ended. A fall looks like this, and
     * so does sitting down: one link cannot tell them apart, so callers must
     * word it as a prompt to check, never as a detected fall. */
    d.stopped = d.stopArmed && !d.moving && f.t - d.stillSince >= 5000;
    return d;
  }

  /* Breathing: a still chest moves ~5 mm, which bends some subcarriers at
   * 8–30 cycles a minute. Sum the spectra of the liveliest subcarriers and
   * accept a peak only if it clearly dominates the band. */
  function breathing(frames, since) {
    var end = frames[frames.length - 1].t, i0 = 0;
    while (i0 < frames.length && frames[i0].t < since) i0++;
    if (end - (frames[i0] ? frames[i0].t : end) < BREATH_MIN_MS) return null;

    var step = 250, t0 = frames[i0].t, n = Math.floor((end - t0) / step);
    var series = [], k, i;
    for (k = 0; k < N_SUB; k++) series.push(new Array(n).fill(0));
    var cnt = new Array(n).fill(0);
    for (i = i0; i < frames.length; i++) {
      var b = Math.floor((frames[i].t - t0) / step);
      if (b >= n) break;
      cnt[b]++;
      for (k = 0; k < N_SUB; k++) series[k][b] += frames[i].a[k];
    }
    var ranked = series.map(function (s) {
      for (var j = 0; j < n; j++) s[j] = cnt[j] ? s[j] / cnt[j] : (j ? s[j - 1] : 0);
      // remove mean and straight-line drift
      var mx = (n - 1) / 2, my = 0, sxy = 0, sxx = 0;
      for (j = 0; j < n; j++) my += s[j] / n;
      for (j = 0; j < n; j++) { sxy += (j - mx) * (s[j] - my); sxx += (j - mx) * (j - mx); }
      var e = 0;
      for (j = 0; j < n; j++) { s[j] -= my + sxy / sxx * (j - mx); e += s[j] * s[j]; }
      return { s: s, e: e };
    }).sort(function (a, b) { return b.e - a.e; }).slice(0, 12);

    var spec = [], best = -1;
    for (var rpm = 6; rpm <= 60; rpm += 0.5) {
      var w = TAU * rpm / 60 * step / 1000, p = 0;
      for (k = 0; k < ranked.length; k++) {
        var re = 0, im = 0, s = ranked[k].s;
        for (i = 0; i < n; i++) {
          var h = 0.5 - 0.5 * Math.cos(TAU * (i + 0.5) / n);
          re += h * s[i] * Math.cos(w * i); im += h * s[i] * Math.sin(w * i);
        }
        p += re * re + im * im;
      }
      spec.push(p);
      if (rpm >= 8 && rpm <= 30 && (best < 0 || p > spec[best])) best = spec.length - 1;
    }
    var ratio = spec[best] / (median(spec) || 1e-12);
    var atEdge = best === 4 || best === 48; // 8 or 30: the real peak is outside the band
    if (ratio < 12 || atEdge) return null;
    return { rpm: 6 + best * 0.5, confidence: clamp(Math.log(ratio / 12) / Math.log(20), 0, 1) };
  }

  /* One word for the whole state, so the UI never re-derives it. */
  function summarize(d) {
    var state = d.cal ? 'calibrating' : d.t == null || !d.scores.length ? 'waiting'
      : d.moving ? 'moving' : d.present ? 'still' : 'empty';
    return {
      state: state, present: !d.cal && d.present, moving: !d.cal && d.moving, level: d.level,
      breath: d.breath ? Math.round(d.breath.rpm) : null,
      rssi: d.rssi == null ? null : Math.round(d.rssi), stopped: !d.cal && d.stopped
    };
  }

  /* ---------- sample scenes ---------- */
  var ROOM = { w: 6, d: 5, h: 2.6 };                 // metres; x ∈ [-3,3], z ∈ [0,5]
  var ROUTER = [-2.5, 1.0, 4.6], BOARD = [2.3, 1.1, 4.7];
  var SCENES = [
    { id: 'walk', name: 'Walking' }, { id: 'empty', name: 'Empty room' },
    { id: 'vitals', name: 'Vital signs' }, { id: 'multi', name: 'Multi-person' },
    { id: 'fall', name: 'Fall' }, { id: 'sleep', name: 'Sleep' }
  ];
  var FALL_AT = 4000, FALL_LOOP = 26000;

  function stroll(s, phase, rx, rz, cz, speed) {
    var a = s * speed + phase;
    var x = rx * Math.sin(a), z = cz + rz * Math.sin(2 * a) / 2;
    var dx = rx * Math.cos(a), dz = rz * Math.cos(2 * a);
    return { x: x, z: z, heading: Math.atan2(dx, dz), gait: s * 1.7 * TAU / 2 };
  }
  function person(p, pose, more) {
    var o = { x: p.x, y: 0, z: p.z, heading: p.heading || 0, gait: p.gait || 0, pose: pose, fall: 0, rpm: 15, bpm: 72 };
    for (var k in more) o[k] = more[k];
    return o;
  }

  /* Who is where, ms after the scene started (negative = before). */
  function peopleAt(scene, ms) {
    var s = ms / 1000;
    if (scene === 'walk') return [person(stroll(s, 0.9, 1.7, 1.7, 2.3, 0.5), 'walk', { bpm: 84, rpm: 18 })];
    if (scene === 'vitals') return [person({ x: 0.5, z: 2.2, heading: Math.PI }, 'sit', { rpm: 15, bpm: 71 })];
    if (scene === 'sleep') return [person({ x: 0.75, z: 2.5, heading: -Math.PI / 2 }, 'lie', { y: 0.5, fall: 1, rpm: 12, bpm: 56 })];
    if (scene === 'multi') return [
      person(stroll(s, 0, 1.3, 1.2, 1.5, 0.55), 'walk', { bpm: 88 }),
      person(stroll(s, 2.4, 1.9, 1.0, 3.4, -0.42), 'walk', { bpm: 79, heading: stroll(s, 2.4, 1.9, 1.0, 3.4, -0.42).heading + Math.PI }),
      person({ x: -1.7, z: 2.2, heading: Math.PI * 0.8 }, 'sit', { bpm: 68 })
    ];
    if (scene === 'fall') {
      var loop = ms < 0 ? ms : ms % FALL_LOOP;
      var w = stroll(Math.min(loop, FALL_AT) / 1000, 3.5, 1.5, 1.2, 2.3, 0.5);
      if (loop < FALL_AT) return [person(w, 'walk', { bpm: 82 })];
      var down = smooth((loop - FALL_AT) / 650);
      var up = smooth((loop - FALL_LOOP + 2500) / 2200);
      return [person(w, 'fall', { fall: down * (1 - up), bpm: 97, rpm: 20 })];
    }
    return [];
  }

  /* 14 joints in metres, feet on the floor at the person's spot. */
  var BONES = [[0, 1], [1, 2], [1, 3], [3, 5], [1, 4], [4, 6], [5, 7], [6, 8], [2, 9], [2, 10], [9, 11], [10, 12], [11, 13], [12, 14]];
  function skeleton(p) {
    // 0 head 1 neck 2 pelvis 3/4 shoulders 5/6 elbows 7/8 hands 9/10 hips 11/12 knees 13/14 feet
    var sw = p.pose === 'walk' ? Math.sin(p.gait) : 0, lift = p.pose === 'walk' ? Math.cos(p.gait) : 0, j;
    if (p.pose === 'sit') {
      j = [[0, 1.3, 0], [0, 1.08, 0], [0, 0.5, 0], [-0.2, 1.05, 0], [0.2, 1.05, 0], [-0.25, 0.78, 0.06], [0.25, 0.78, 0.06],
        [-0.14, 0.62, 0.3], [0.14, 0.62, 0.3], [-0.1, 0.5, 0], [0.1, 0.5, 0], [-0.13, 0.5, 0.44], [0.13, 0.5, 0.44], [-0.13, 0.04, 0.46], [0.13, 0.04, 0.46]];
    } else {
      j = [[0, 1.68, 0.02], [0, 1.46, 0], [0, 0.94, 0], [-0.2, 1.43, 0], [0.2, 1.43, 0],
        [-0.27, 1.16, -0.16 * sw], [0.27, 1.16, 0.16 * sw], [-0.28, 0.92, -0.3 * sw + 0.08], [0.28, 0.92, 0.3 * sw + 0.08],
        [-0.1, 0.94, 0], [0.1, 0.94, 0], [-0.11, 0.5, 0.2 * sw + 0.05], [0.11, 0.5, -0.2 * sw + 0.05],
        [-0.11, 0.04 + 0.12 * Math.max(0, lift), 0.34 * sw], [0.11, 0.04 + 0.12 * Math.max(0, -lift), -0.34 * sw]];
    }
    var tilt = p.fall * 1.5, ct = Math.cos(tilt), st = Math.sin(tilt);
    var ch = Math.cos(p.heading), sh = Math.sin(p.heading);
    return j.map(function (v) {
      var y = v[1] * ct - v[2] * st, z = v[1] * st + v[2] * ct;
      // lying down, the body rests on its back thickness rather than in the floor
      y = Math.max(0.04, y + 0.1 * p.fall);
      return [p.x + v[0] * ch + z * sh, p.y + y, p.z - v[0] * sh + z * ch];
    });
  }

  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

  /* One CSI frame: fixed echoes off walls and furniture plus moving echoes off
   * bodies, summed as waves on each subcarrier, then receiver noise and gain. */
  function frameAt(scene, ms, seq) {
    var people = peopleAt(scene, ms), echoes = [];
    people.forEach(function (p) {
      var j = skeleton(p), s = ms / 1000;
      var chest = [(j[1][0] + j[2][0]) / 2, (j[1][1] + j[2][1]) / 2, (j[1][2] + j[2][2]) / 2];
      var breathe = 0.010 * Math.sin(TAU * p.rpm / 60 * s) + 0.0006 * Math.sin(TAU * p.bpm / 60 * s);
      [[chest, 0.42, breathe], [j[7], 0.1, 0], [j[13], 0.14, 0]].forEach(function (e) {
        var a = dist(ROUTER, e[0]), b = dist(e[0], BOARD);
        var g = e[1] / Math.max(1.2, a * b) * 2.4;
        echoes.push({ d: a + b + e[2], g: g });
        // The same body also scatters via the walls. These longer routes are what
        // make it frequency-selective, i.e. visible after gain is divided out.
        echoes.push({ d: a + b + 6.3 + e[2] * 0.8, g: g * 0.8 }, { d: a + b + 13.1 - e[2] * 0.7, g: g * 0.6 });
      });
    });
    for (var i = 0; i < 6; i++) echoes.push({ d: 4.8 + i * 1.9 + hash01(i, 1, 0), g: 0.55 / (1 + i) * (0.7 + 0.6 * hash01(i, 2, 0)) });
    echoes.push({ d: dist(ROUTER, BOARD), g: 0.6 }); // direct path, dulled by furniture

    var gain = 24 * (1 + 0.06 * gauss(seq, 99, 0)), amp = [], power = 0;
    for (var k = 0; k < N_SUB; k++) {
      var f = 2.437e9 + (k - 25.5) * 312500, re = 0, im = 0;
      for (var n = 0; n < echoes.length; n++) {
        var ph = TAU * f * echoes[n].d / 299792458;
        re += echoes[n].g * Math.cos(ph); im -= echoes[n].g * Math.sin(ph);
      }
      var v = Math.hypot(re + 0.014 * gauss(seq, k, 1), im + 0.014 * gauss(seq, k, 2));
      power += v * v / N_SUB;
      amp.push(v * gain);
    }
    return { seq: seq, t: ms, rssi: -47 + 10 * Math.log(power) / Math.LN10, amp: amp };
  }

  /* ---------- home-security rule: what deserves a log line or an alarm ---------- */
  function diffEvents(prev, next, armed) {
    var out = [];
    if (next.state === 'waiting' || next.state === 'calibrating') return out;
    var was = prev && prev.state !== 'waiting' && prev.state !== 'calibrating' ? prev : null;
    if (next.present && !(was && was.present)) out.push({ kind: armed ? 'alarm' : 'enter', text: armed ? 'Movement while you’re away' : 'Someone’s in the room' });
    else if (armed && next.moving && !(was && was.moving)) out.push({ kind: 'alarm', text: 'Movement while you’re away' });
    else if (was && was.present && !next.present) out.push({ kind: 'leave', text: 'Room is empty' });
    else if (was && !was.moving && next.moving) out.push({ kind: 'move', text: 'Moving again' });
    if (next.stopped && !(was && was.stopped)) out.push({ kind: 'stop', text: 'Movement stopped suddenly. Check on them' });
    return out;
  }

  var api = {
    N_SUB: N_SUB, RATE: RATE, ON: ON, SAMPLE_FLOOR: SAMPLE_FLOOR, ROOM: ROOM, ROUTER: ROUTER, BOARD: BOARD, SCENES: SCENES, BONES: BONES,
    FALL_AT: FALL_AT,
    parseLine: parseLine, formatLine: formatLine, splitLines: splitLines,
    createDetector: createDetector, startCalibration: startCalibration, push: push, summarize: summarize,
    peopleAt: peopleAt, skeleton: skeleton, frameAt: frameAt, diffEvents: diffEvents
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.WispEngine = api;
})(typeof self !== 'undefined' ? self : this);
