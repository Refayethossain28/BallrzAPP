/*!
 * ApexVIP lounge music — an original solo jazz-piano ballad played live by the
 * Web Audio API, heard as if from across a quiet hotel lounge. The left hand
 * plays a low bass note and a soft rootless voicing through ii–V–I changes;
 * the right hand improvises sparse phrases from each chord's scale. The room
 * does the rest: most of what you hear is the room's reflections, with the
 * piano's brightness softened by the distance. Nothing is recorded or
 * downloaded, so there is no music licence or audio file involved, and it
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

  const BPM = 52; // a slow ballad
  const BEAT = 60 / BPM;
  const BAR = 4 * BEAT;
  const SWING = 0.64; // the off-beat eighth lands at 64% of the beat
  const VOLUME = 0.052; // background level: a soft hint of music, not a feature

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

  // Left-hand voicing rhythms for a one-chord bar: [beat, length in beats].
  // Ballad style: mostly held chords, sometimes placed after the bass note.
  const WHOLE = [[0, 3.8]], LATE = [[1, 2.8]], CHARLESTON = [[0, 1.3], [1 + SWING, 2.2]];
  const HALVES = [[0, 1.9], [2, 1.9]];
  const COMP_UNDER = [{ w: 0.45, hits: WHOLE }, { w: 0.35, hits: LATE }, { w: 0.2, hits: CHARLESTON }];
  const COMP_GAP = [{ w: 0.35, hits: WHOLE }, { w: 0.35, hits: HALVES }, { w: 0.3, hits: LATE }];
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
  // A plush room: a few early reflections off nearby walls, then a soft,
  // dark tail (carpet and furnishings soak up the highs).
  function impulse(ctx, rnd, seconds) {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const pre = Math.floor(sr * 0.012);
    const b = ctx.createBuffer(2, len, sr);
    const early = [[0.009, 0.5], [0.014, 0.42], [0.021, 0.36], [0.029, 0.3], [0.038, 0.24], [0.051, 0.18], [0.066, 0.13]];
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let lp = 0;
      for (let i = pre; i < len; i++) {
        lp += 0.14 * ((rnd() * 2 - 1) - lp);
        d[i] = lp * Math.pow(1 - (i - pre) / (len - pre), 3.2);
      }
      for (const [at, a] of early) {
        const i = Math.floor(sr * (at + (c ? 0.0031 : 0) + rnd() * 0.002));
        d[i] += (rnd() < 0.5 ? -a : a) * 0.6;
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
    const stopAt = end + 0.6;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.3;
    const open = Math.min(9000, f * (3 + 6 * vel));
    lp.frequency.setValueAtTime(open, t);
    lp.frequency.setTargetAtTime(Math.max(420, f * 1.6), t + 0.01, sustain * 0.35);
    const e = ctx.createGain();
    const peak = 0.2 * vel;
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(peak, t + 0.014); // a rounded, unhurried touch
    e.gain.setTargetAtTime(peak * 0.42, t + 0.014, 0.1);
    e.gain.setTargetAtTime(0, t + 0.12, sustain);
    e.gain.setTargetAtTime(0, end, 0.11); // damper, with a little pedal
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
    he.gain.linearRampToValueAtTime(0.005 * vel, t + 0.002);
    he.gain.setTargetAtTime(0, t + 0.002, 0.012);
    h.connect(bp); bp.connect(he); he.connect(out);
    h.start(t, (midi * 0.0137) % 0.8); h.stop(t + 0.08);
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
    const hum = () => (rnd() - 0.5) * 0.02;
    const s0 = this.bar * 2;
    const c1 = this.chordAt(s0), c2 = this.chordAt(s0 + 1), next = this.chordAt(s0 + 2);
    const intro = this.barsPlayed === 0;

    // The right hand decides first, so the left hand can leave it room.
    if (this.phrase === 0) this.phrase = rnd() < (this.pass ? 0.55 : 0.4) ? 1 + Math.floor(rnd() * 2) : -1;
    const singing = this.phrase > 0;

    // Left hand: soft rootless voicings behind the melody.
    const comp = (chord, hits) => {
      const v = this.voicing(chord);
      const roll = rnd() < 0.45;
      for (const [beat, len] of hits) {
        const vel = 0.14 + rnd() * 0.04;
        v.forEach((m, k) => piano(ctx, out.lh, noise, t0 + beat * BEAT + 0.02 + hum() + (roll ? k * 0.022 : 0), m, vel, len * BEAT));
      }
    };
    if (c1 === c2) comp(c1, weighted(rnd, singing ? COMP_UNDER : COMP_GAP).hits);
    else { comp(c1, [[0, 1.9]]); comp(c2, [[2, 1.9]]); }
    // In a gap, sometimes a quiet rising arpeggio of the chord on beats 3–4.
    if (!singing && !intro && c1 === c2 && rnd() < 0.2) {
      const tones = Q[c2.q].tones.slice(0, 3).map((x) => 72 + ((c2.pc + x) % 12)).sort((a, b) => a - b);
      tones.forEach((m, k) => piano(ctx, out.rh, noise, t0 + eighthAt(4 + k) + hum(), m, 0.2 + k * 0.025, BEAT * (2 - k * 0.5)));
    }

    // Left hand's bass notes: the root held under each chord, sometimes
    // stepping to the fifth (or a low approach note) halfway through.
    if (!intro) {
      const root = (pc) => 36 + pc;
      const fifthOf = (c) => { const m = root(c.pc) + Q[c.q].fifth; return m > 47 ? m - 12 : m; };
      const low = (m, at, len, vel) => piano(ctx, out.bass, noise, t0 + at * BEAT + hum(), m, vel, len * BEAT);
      if (c1 !== c2) { low(root(c1.pc), 0, 1.9, 0.2); low(root(c2.pc), 2, 1.9, 0.18); }
      else if (rnd() < 0.55) low(root(c1.pc), 0, 3.8, 0.2);
      else if (rnd() < 0.6) { low(root(c1.pc), 0, 1.9, 0.2); low(fifthOf(c1), 2, 1.9, 0.16); }
      else { low(root(c1.pc), 0, 2.9, 0.2); low(root(next.pc) + (rnd() < 0.5 ? 1 : -1), 3, 0.9, 0.14); }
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
        const vel = 0.4 + rnd() * 0.1 + (end ? 0.02 : 0);
        if (len >= 2 && rnd() < 0.15) piano(ctx, out.rh, noise, t - 0.06, n - 1, vel * 0.55, 0.07);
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

  // Mixer: the piano across the room. A little direct sound, dulled by the
  // distance, and mostly the room's reflections; a gentle compressor; the
  // fader.
  function mixer(ctx, rnd) {
    const master = ctx.createGain();
    master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -24; comp.knee.value = 18; comp.ratio.value = 2.5;
    comp.attack.value = 0.02; comp.release.value = 0.4;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass'; tone.frequency.value = 3400; tone.Q.value = 0.5;
    const thin = ctx.createBiquadFilter();
    thin.type = 'highpass'; thin.frequency.value = 70; thin.Q.value = 0.5;
    const dry = ctx.createGain(); dry.gain.value = 0.12;
    const air = ctx.createBiquadFilter();
    air.type = 'lowpass'; air.frequency.value = 1700; air.Q.value = 0.4;
    const verb = ctx.createConvolver(); verb.buffer = impulse(ctx, rnd, 2.8);
    const wet = ctx.createGain(); wet.gain.value = 0.8;
    const unboom = ctx.createBiquadFilter(); // keeps the room's low end from booming
    unboom.type = 'highpass'; unboom.frequency.value = 140; unboom.Q.value = 0.5;
    dry.connect(air); air.connect(comp); verb.connect(unboom); unboom.connect(wet); wet.connect(comp);
    comp.connect(thin); thin.connect(tone); tone.connect(master); master.connect(ctx.destination);
    return {
      master,
      // One bus per play session (dropped on stop, so queued notes go silent).
      // The piano sits in a narrow spot, as a distant source does; the room
      // around it is wide.
      bus() {
        const b = ctx.createGain(); b.connect(dry); b.connect(verb);
        return { node: b, lh: panned(ctx, b, -0.03), rh: panned(ctx, b, 0.03), bass: panned(ctx, b, -0.06) };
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
      mix.master.gain.linearRampToValueAtTime(VOLUME, now + 6);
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
  // ('lh', 'rh' or 'bass') keeps just that part audible.
  function render(seconds, seed, solo) {
    const OAC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    const oc = new OAC(2, Math.ceil(44100 * seconds), 44100);
    const rnd = mulberry32(seed || 1);
    const m = mixer(oc, rnd);
    m.master.gain.value = VOLUME;
    const parts = m.bus();
    if (solo) for (const k of ['lh', 'rh', 'bass']) if (k !== solo) parts[k].gain.value = 0;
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
