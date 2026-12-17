/*!
 * ApexVIP lounge music — an original piano-jazz trio played live by the Web
 * Audio API. Rootless piano voicings move smoothly through ii–V–I changes, an
 * upright-style bass plays in two, brushes keep a soft swing, and the right
 * hand improvises sparse phrases from each chord's scale. Nothing is recorded
 * or downloaded, so there is no music licence or audio file involved, and it
 * never plays the same way twice.
 *
 *   ApexLounge.start()   fade in. On iPhone the first start must come from a tap.
 *   ApexLounge.stop()    fade out and let the audio hardware sleep.
 *   ApexLounge.running   true while it's sounding.
 *   ApexLounge.render(seconds, seed) → Promise<AudioBuffer>, offline (tests).
 *
 * It asks iOS for the "ambient" audio session, so it mixes with (rather than
 * stops) anything else playing, and stays quiet when the phone is on silent.
 */
(function (root) {
  'use strict';

  const BPM = 74;
  const BEAT = 60 / BPM;
  const BAR = 4 * BEAT;
  const SWING = 0.64; // the off-beat eighth lands at 64% of the beat
  const VOLUME = 0.8;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // Chord qualities: two rootless left-hand voicings (A and B forms, semitones
  // above the root), the right hand's scale, and the chord tones it lands on.
  const Q = {
    maj9: { A: [4, 7, 11, 14], B: [11, 14, 16, 19], scale: [0, 2, 4, 7, 9, 11], tones: [4, 11, 14, 7], fifth: 7 },
    m9:   { A: [3, 7, 10, 14], B: [10, 14, 15, 19], scale: [0, 2, 3, 5, 7, 9, 10], tones: [3, 10, 14, 7], fifth: 7 },
    d13:  { A: [10, 14, 16, 21], B: [4, 9, 10, 14], scale: [0, 2, 4, 7, 9, 10], tones: [4, 10, 9, 14], fifth: 7 },
    d7b9: { A: [10, 13, 16, 20], B: [4, 8, 10, 13], scale: [0, 1, 3, 4, 7, 8, 10], tones: [4, 10, 13, 8], fifth: 7 },
    sus:  { A: [5, 10, 14, 21], B: [10, 14, 17, 21], scale: [0, 2, 5, 7, 9, 10], tones: [5, 10, 14, 9], fifth: 7 },
    m7b5: { A: [3, 6, 10, 14], B: [10, 14, 15, 18], scale: [0, 2, 3, 5, 6, 8, 10], tones: [3, 6, 10], fifth: 6 },
  };

  // Eight-bar forms: [semitones above the key, quality, beats]. Stock jazz
  // changes (ii–V–I, turnarounds), not any particular song.
  const FORMS = [
    [[0, 'maj9', 4], [9, 'm9', 4], [2, 'm9', 4], [7, 'd13', 4], [4, 'm9', 4], [9, 'd7b9', 4], [2, 'm9', 2], [7, 'd13', 2], [0, 'maj9', 4]],
    [[5, 'maj9', 4], [10, 'd13', 4], [4, 'm9', 4], [9, 'd7b9', 4], [2, 'm9', 4], [7, 'd13', 4], [0, 'maj9', 4], [7, 'sus', 4]],
    [[2, 'm7b5', 4], [7, 'd7b9', 4], [0, 'm9', 8], [5, 'm9', 4], [10, 'd13', 4], [3, 'maj9', 4], [7, 'd7b9', 4]],
    [[0, 'maj9', 4], [2, 'm9', 4], [4, 'm9', 4], [2, 'm9', 4], [0, 'maj9', 4], [5, 'maj9', 4], [2, 'm9', 2], [7, 'd13', 2], [0, 'maj9', 2], [7, 'sus', 2]],
  ];
  const KEYS = [5, 10, 3, 1, 8, 0, 7]; // F, B♭, E♭, D♭, A♭, C, G

  // Left-hand comping rhythms for a one-chord bar: [beat, length in beats].
  // Sparser while the right hand plays a phrase, fuller in the gaps.
  const WHOLE = [[0, 3.8]], CHARLESTON = [[0, 1.3], [1 + SWING, 2.2]];
  const HALVES = [[0, 1.9], [2, 1.9]], PUSH = [[0, 1.1], [2 + SWING, 1.2]];
  const COMP_UNDER = [{ w: 0.5, hits: CHARLESTON }, { w: 0.35, hits: PUSH }, { w: 0.15, hits: HALVES }];
  const COMP_GAP = [{ w: 0.5, hits: WHOLE }, { w: 0.2, hits: HALVES }, { w: 0.3, hits: CHARLESTON }];
  // Right-hand rhythm cells: [eighth (0–7), length in eighths].
  const CELLS = [
    [[0, 3]],
    [[0, 1], [1, 1], [2, 3]],
    [[1, 1], [2, 1], [3, 1], [4, 4]],
    [[2, 1], [3, 1], [4, 2], [6, 2]],
    [[0, 2], [3, 1], [4, 4]],
    [[4, 1], [5, 1], [6, 1], [7, 1]],
    [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 2]],
  ];
  const eighthAt = (e) => (Math.floor(e / 2) + (e % 2 ? SWING : 0)) * BEAT;
  const pick = (rnd, xs) => xs[Math.floor(rnd() * xs.length)];
  function weighted(rnd, xs) {
    let r = rnd() * xs.reduce((s, x) => s + x.w, 0);
    for (const x of xs) { r -= x.w; if (r <= 0) return x; }
    return xs[xs.length - 1];
  }

  // ── Instruments ───────────────────────────────────────────────────────────
  function noiseBuffer(ctx, rnd) {
    const b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1;
    return b;
  }
  function impulse(ctx, rnd, seconds) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const pre = Math.floor(ctx.sampleRate * 0.022);
    const b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let lp = 0;
      for (let i = pre; i < len; i++) {
        lp += 0.3 * ((rnd() * 2 - 1) - lp); // darker tail
        d[i] = lp * Math.pow(1 - (i - pre) / (len - pre), 2.8);
      }
    }
    return b;
  }
  function panned(ctx, out, pan) {
    const g = ctx.createGain();
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p); p.connect(out);
    } else g.connect(out);
    return g;
  }
  // A soft, warm acoustic-style piano, kept light for phones: one waveform
  // holding the piano's first eight partials, a second slightly detuned
  // string, a tone filter that closes as the note fades (high partials die
  // first), and a faint felt-hammer knock.
  const PARTIALS = [0, 1, 0.5, 0.27, 0.15, 0.08, 0.045, 0.025, 0.012];
  function pianoWave(ctx) {
    if (!ctx._apexPiano) {
      const real = new Float32Array(PARTIALS.length);
      ctx._apexPiano = ctx.createPeriodicWave(real, Float32Array.from(PARTIALS), { disableNormalization: false });
    }
    return ctx._apexPiano;
  }
  function piano(ctx, out, noise, t, midi, vel, dur) {
    const f = hz(midi);
    const low = Math.max(0, Math.min(1, (88 - midi) / 52));
    const sustain = 0.8 + 2.8 * low;
    const end = t + dur;
    const stopAt = end + 0.45;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.3;
    const open = Math.min(9000, f * (3 + 6 * vel));
    lp.frequency.setValueAtTime(open, t);
    lp.frequency.setTargetAtTime(Math.max(420, f * 1.6), t + 0.01, sustain * 0.35);
    const e = ctx.createGain();
    const peak = 0.2 * vel;
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(peak, t + 0.006);
    e.gain.setTargetAtTime(peak * 0.42, t + 0.006, 0.09);
    e.gain.setTargetAtTime(0, t + 0.12, sustain);
    e.gain.setTargetAtTime(0, end, 0.075); // damper
    lp.connect(e); e.connect(out);
    const wave = pianoWave(ctx);
    for (const [mult, lvl] of [[1, 1], [1.0011, 0.5]]) {
      const o = ctx.createOscillator();
      o.setPeriodicWave(wave);
      o.frequency.value = f * mult;
      const g = ctx.createGain(); g.gain.value = lvl;
      o.connect(g); g.connect(lp);
      o.start(t); o.stop(stopAt);
    }
    const h = ctx.createBufferSource();
    h.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = Math.min(3800, f * 5); bp.Q.value = 1.2;
    const he = ctx.createGain();
    he.gain.setValueAtTime(0, t);
    he.gain.linearRampToValueAtTime(0.012 * vel, t + 0.002);
    he.gain.setTargetAtTime(0, t + 0.002, 0.012);
    h.connect(bp); bp.connect(he); he.connect(out);
    h.start(t, (midi * 0.0137) % 0.8); h.stop(t + 0.08);
  }
  // Upright-style bass: a rounded pluck that blooms and fades.
  function bass(ctx, node, t, midi, vel, dur) {
    const f = hz(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.8;
    lp.frequency.setValueAtTime(1100, t);
    lp.frequency.setTargetAtTime(420, t, 0.07);
    const e = ctx.createGain();
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(0.12 * vel, t + 0.014);
    e.gain.setTargetAtTime(0.056 * vel, t + 0.014, 0.12);
    e.gain.setTargetAtTime(0, t + 0.3, 1.1);
    e.gain.setTargetAtTime(0, t + dur, 0.06);
    lp.connect(e); e.connect(node);
    for (const [type, mult, lvl] of [['triangle', 1, 1], ['sine', 1, 0.9], ['sine', 2, 0.18]]) {
      const o = ctx.createOscillator();
      o.type = type; o.frequency.value = f * mult;
      const g = ctx.createGain(); g.gain.value = lvl;
      o.connect(g); g.connect(lp);
      o.start(t); o.stop(t + dur + 0.4);
    }
  }
  // Brushes: a slow swish on each beat and soft taps on the ride pattern.
  function brush(ctx, node, noise, t, tap, vel, rnd) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = tap ? 4600 : 3200; bp.Q.value = tap ? 0.9 : 0.5;
    const e = ctx.createGain();
    let len;
    e.gain.setValueAtTime(0, t);
    if (tap) {
      e.gain.linearRampToValueAtTime(0.22 * vel, t + 0.003);
      e.gain.setTargetAtTime(0, t + 0.003, 0.05);
      len = 0.4;
    } else {
      e.gain.linearRampToValueAtTime(0.07 * vel, t + BEAT * 0.55);
      e.gain.linearRampToValueAtTime(0, t + BEAT * 1.05);
      len = BEAT * 1.1;
    }
    src.connect(bp); bp.connect(e); e.connect(node);
    src.start(t, rnd() * 0.5); src.stop(t + len);
  }

  // ── The band ──────────────────────────────────────────────────────────────
  function Band(ctx, out, rnd) {
    this.ctx = ctx; this.out = out; this.rnd = rnd;
    this.noise = noiseBuffer(ctx, rnd);
    this.lh = null; this.mel = 74;
    this.barsPlayed = 0;
    this.newSection(true);
  }
  Band.prototype.newSection = function (first) {
    const rnd = this.rnd;
    const prevKey = this.key;
    this.form = pick(rnd, FORMS);
    do { this.key = pick(rnd, KEYS); } while (!first && this.key === prevKey);
    // Half-bar slots: which chord sounds in each half of each bar.
    this.slots = [];
    for (const [deg, q, beats] of this.form) {
      const chord = { pc: (this.key + deg) % 12, q };
      for (let i = 0; i < beats / 2; i++) this.slots.push(chord);
    }
    this.bar = 0; this.pass = 0;
    this.phrase = first ? -1 : 0; // >0 bars left to play, <0 bars left to rest
  };
  Band.prototype.chordAt = function (slot) { return this.slots[slot % this.slots.length]; };
  Band.prototype.voicing = function (chord) {
    let best = null, cost = Infinity;
    for (const form of ['A', 'B']) {
      for (let base = 36; base <= 72; base += 12) {
        const notes = Q[chord.q][form].map((i) => base + chord.pc + i);
        const lo = notes[0], hi = notes[notes.length - 1];
        if (lo < 50 || lo > 62 || hi > 77) continue;
        const c = this.lh ? notes.reduce((s, n, k) => s + Math.abs(n - this.lh[k]), 0) : Math.abs(lo - 55);
        if (c < cost) { cost = c; best = notes; }
      }
    }
    this.lh = best || Q[chord.q].A.map((i) => 48 + chord.pc + i);
    return this.lh;
  };
  Band.prototype.melodyNote = function (chord, strong) {
    const rnd = this.rnd, scale = Q[chord.q].scale;
    const notes = [];
    for (let m = 65; m <= 86; m++) if (scale.includes((m - chord.pc + 120) % 12)) notes.push(m);
    let i = notes.reduce((b, n, k) => (Math.abs(n - this.mel) < Math.abs(notes[b] - this.mel) ? k : b), 0);
    let step = pick(rnd, [-2, -1, -1, 1, 1, 2]);
    if (this.mel > 81) step = -Math.abs(step);
    if (this.mel < 69) step = Math.abs(step);
    i = Math.max(0, Math.min(notes.length - 1, i + step));
    let n = notes[i];
    if (strong && rnd() < 0.7) {
      const tones = Q[chord.q].tones.map((x) => (chord.pc + x) % 12);
      const near = notes.filter((m) => tones.includes(m % 12) && Math.abs(m - n) <= 3);
      if (near.length) n = pick(rnd, near);
    }
    this.mel = n;
    return n;
  };
  // Schedules one bar starting at time t0.
  Band.prototype.playBar = function (t0) {
    const { ctx, out, rnd, noise } = this;
    const hum = () => (rnd() - 0.5) * 0.014;
    const s0 = this.bar * 2;
    const c1 = this.chordAt(s0), c2 = this.chordAt(s0 + 1), next = this.chordAt(s0 + 2);
    const intro = this.barsPlayed === 0;

    // The right hand decides first, so the left hand can leave it room.
    if (this.phrase === 0) this.phrase = rnd() < (this.pass ? 0.75 : 0.55) ? 1 + Math.floor(rnd() * 2) : -1;
    const singing = this.phrase > 0;

    // Left hand: soft rootless voicings behind the melody.
    const comp = (chord, hits) => {
      const v = this.voicing(chord);
      const roll = rnd() < 0.35;
      for (const [beat, len] of hits) {
        const vel = 0.2 + rnd() * 0.06;
        v.forEach((m, k) => piano(ctx, out.lh, noise, t0 + beat * BEAT + hum() + (roll ? k * 0.014 : 0), m, vel, len * BEAT));
      }
    };
    if (c1 === c2) comp(c1, weighted(rnd, singing ? COMP_UNDER : COMP_GAP).hits);
    else { comp(c1, [[0, 1.9]]); comp(c2, [[2, 1.9]]); }
    // In a gap, sometimes a quiet rising arpeggio of the chord on beats 3–4.
    if (!singing && !intro && c1 === c2 && rnd() < 0.35) {
      const tones = Q[c2.q].tones.slice(0, 3).map((x) => 72 + ((c2.pc + x) % 12)).sort((a, b) => a - b);
      tones.forEach((m, k) => piano(ctx, out.rh, noise, t0 + eighthAt(4 + k) + hum(), m, 0.32 + k * 0.04, BEAT * (2 - k * 0.5)));
    }

    // Bass
    if (!intro) {
      const root = (pc) => 36 + pc;
      const fifthOf = (c) => { const m = root(c.pc) + Q[c.q].fifth; return m > 50 ? m - 12 : m; };
      if (c1 === c2 && rnd() < 0.3) {
        const r = root(c1.pc), third = r + Q[c1.q].tones[0] % 12;
        const target = root(next.pc), approach = target + (rnd() < 0.5 ? 1 : -1);
        [r, third, fifthOf(c1), approach].forEach((m, k) => bass(ctx, out.bass, t0 + k * BEAT + hum(), m, 0.85 + rnd() * 0.1, BEAT * 0.95));
      } else if (c1 === c2) {
        bass(ctx, out.bass, t0 + hum(), root(c1.pc), 0.95, BEAT * 1.9);
        bass(ctx, out.bass, t0 + 2 * BEAT + hum(), rnd() < 0.75 ? fifthOf(c1) : root(c1.pc) + 12, 0.85, BEAT * 1.9);
      } else {
        bass(ctx, out.bass, t0 + hum(), root(c1.pc), 0.95, BEAT * 1.9);
        bass(ctx, out.bass, t0 + 2 * BEAT + hum(), root(c2.pc), 0.9, BEAT * 1.9);
      }
      // Brushes
      for (let b = 0; b < 4; b++) brush(ctx, out.kit, noise, t0 + b * BEAT, false, 0.8 + rnd() * 0.3, rnd);
      for (const [beat, v] of [[0, 0.45], [1, 0.9], [1 + SWING, 0.4], [2, 0.45], [3, 0.9], [3 + SWING, 0.4]]) {
        brush(ctx, out.kit, noise, t0 + beat * BEAT + hum(), true, v * (0.8 + rnd() * 0.3), rnd);
      }
    }

    // Right hand: phrases of one or two bars, then space.
    if (this.phrase > 0) {
      const last = this.phrase === 1;
      const cell = pick(rnd, CELLS);
      cell.forEach(([e, len], k) => {
        const chord = e < 4 ? c1 : c2;
        const end = last && k === cell.length - 1;
        const n = this.melodyNote(chord, e % 4 === 0 || end);
        const t = t0 + eighthAt(e) + hum();
        const d = (end ? Math.max(len, 3) : len) * BEAT * 0.5;
        const vel = 0.6 + rnd() * 0.16 + (end ? 0.04 : 0);
        if (len >= 2 && rnd() < 0.15) piano(ctx, out.rh, noise, t - 0.045, n - 1, vel * 0.55, 0.05);
        piano(ctx, out.rh, noise, t, n, vel, d);
      });
      this.phrase--;
      if (this.phrase === 0) this.phrase = -(1 + Math.floor(rnd() * 2));
    } else if (this.phrase < 0) this.phrase++;

    this.barsPlayed++;
    this.bar++;
    if (this.bar * 2 >= this.slots.length) {
      this.bar = 0;
      if (++this.pass >= 2) this.newSection(false);
    }
  };

  // Mixer: dry + room reverb, a gentle compressor, then the fader.
  function mixer(ctx, rnd) {
    const master = ctx.createGain();
    master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 18; comp.ratio.value = 3;
    comp.attack.value = 0.01; comp.release.value = 0.3;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass'; tone.frequency.value = 7500;
    const dry = ctx.createGain(); dry.gain.value = 0.85;
    const verb = ctx.createConvolver(); verb.buffer = impulse(ctx, rnd, 1.4);
    const wet = ctx.createGain(); wet.gain.value = 0.4;
    dry.connect(comp); verb.connect(wet); wet.connect(comp);
    comp.connect(tone); tone.connect(master); master.connect(ctx.destination);
    return {
      master,
      // One bus per play session (dropped on stop, so queued notes go silent),
      // with a fixed place in the stereo image for each instrument.
      bus() {
        const b = ctx.createGain(); b.connect(dry); b.connect(verb);
        return { node: b, lh: panned(ctx, b, -0.22), rh: panned(ctx, b, 0.2), bass: panned(ctx, b, -0.05), kit: panned(ctx, b, 0.3) };
      },
    };
  }

  // ── Live player ───────────────────────────────────────────────────────────
  let ctx = null, mix = null, band = null, bus = null, timer = null, nextBar = 0, want = false;
  function tick() {
    if (!want || !ctx || !bus) return;
    if (nextBar < ctx.currentTime) nextBar = ctx.currentTime + 0.1;
    while (nextBar < ctx.currentTime + 0.9) { band.playBar(nextBar); nextBar += BAR; }
  }
  function start() {
    want = true;
    try { if (root.navigator && navigator.audioSession && navigator.audioSession.type !== 'ambient') navigator.audioSession.type = 'ambient'; } catch (_) {}
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return Promise.resolve(false);
    if (!ctx) {
      try { ctx = new AC({ latencyHint: 'playback' }); } catch (_) { ctx = new AC(); }
      const rnd = mulberry32((Date.now() ^ (Math.random() * 1e9)) >>> 0);
      mix = mixer(ctx, rnd);
      band = new Band(ctx, null, rnd);
    }
    if (!bus) {
      bus = mix.bus(); band.out = bus;
      const now = ctx.currentTime;
      mix.master.gain.cancelScheduledValues(now);
      mix.master.gain.setValueAtTime(mix.master.gain.value, now);
      mix.master.gain.linearRampToValueAtTime(VOLUME, now + 3);
      nextBar = now + 0.12;
    }
    if (!timer) timer = setInterval(tick, 200);
    const p = ctx.state === 'running' ? Promise.resolve() : ctx.resume();
    return Promise.resolve(p).then(() => { tick(); return ctx.state === 'running'; }, () => false);
  }
  function stop() {
    want = false;
    if (timer) { clearInterval(timer); timer = null; }
    if (!ctx || !bus) return;
    const old = bus; bus = null;
    const now = ctx.currentTime;
    mix.master.gain.cancelScheduledValues(now);
    mix.master.gain.setValueAtTime(mix.master.gain.value, now);
    mix.master.gain.linearRampToValueAtTime(0, now + 0.7);
    setTimeout(() => {
      try { old.node.disconnect(); } catch (_) {}
      if (!want && ctx.state === 'running') ctx.suspend().catch(() => {});
    }, 800);
  }
  // Offline render (tests): the same band and mixer, at full fader. `solo`
  // ('lh', 'rh', 'bass' or 'kit') keeps just that part audible.
  function render(seconds, seed, solo) {
    const OAC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    const oc = new OAC(2, Math.ceil(44100 * seconds), 44100);
    const rnd = mulberry32(seed || 1);
    const m = mixer(oc, rnd);
    m.master.gain.value = VOLUME;
    const parts = m.bus();
    if (solo) for (const k of ['lh', 'rh', 'bass', 'kit']) if (k !== solo) parts[k].gain.value = 0;
    const b = new Band(oc, parts, rnd);
    for (let t = 0.05; t < seconds; t += BAR) b.playBar(t);
    return oc.startRendering();
  }

  root.ApexLounge = {
    start, stop, render,
    get running() { return want && !!ctx && ctx.state === 'running'; },
    get wanted() { return want; },
    BPM,
  };
})(typeof window !== 'undefined' ? window : globalThis);
