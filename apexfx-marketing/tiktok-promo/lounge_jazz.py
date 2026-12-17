"""Original lounge-jazz piano bed for the ApexFX promo (20 s, 72 bpm, 6 bars in F).

Mixed to sit in the background, like a pianist across a quiet luxury lounge:
a light touch, a large warm room, a whisper of cymbal, and a soft level
(about -38 LUFS).

Everything is synthesised here from scratch (no samples, no borrowed melody),
so the track is ours to use. Writes lounge_jazz.wav (44.1 kHz stereo).

    python3 lounge_jazz.py [--transpose N] [--seed S] [--out file.wav]
"""
import argparse
import wave
import numpy as np

# Variations for a video series: a different key and humanisation per video.
_ap = argparse.ArgumentParser()
_ap.add_argument('--transpose', type=int, default=0, help='semitones (e.g. -2 = Eb)')
_ap.add_argument('--seed', type=int, default=42)
_ap.add_argument('--out', default='lounge_jazz.wav')
ARGS = _ap.parse_args()

SR = 44100
BPM = 72
BEAT = 60 / BPM               # 0.625 s
BAR = 4 * BEAT                # 3.33 s → 6 bars = 20 s
DUR = 20.0
SWING = 0.62                  # off-beat eighth lands at 62% of the beat
rng = np.random.default_rng(ARGS.seed)

def hz(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)

def note_name(n):
    names = {'C': 0, 'Db': 1, 'D': 2, 'Eb': 3, 'E': 4, 'F': 5, 'Gb': 6, 'G': 7, 'Ab': 8, 'A': 9, 'Bb': 10, 'B': 11}
    return 12 * (int(n[-1]) + 1) + names[n[:-1]] + ARGS.transpose

def chord(*names):
    return [note_name(n) for n in names]

def swung(bar, beat, eighth=0):
    """Time of a beat (0-3) in a bar, optionally its swung off-beat."""
    return bar * BAR + (beat + (SWING if eighth else 0)) * BEAT

out = np.zeros((int(SR * DUR) + SR, 2))

def add(sig, start, pan=0.0, gain=1.0):
    i = int(start * SR)
    n = min(len(sig), len(out) - i)
    if n <= 0:
        return
    left = np.cos((pan + 1) * np.pi / 4)
    right = np.sin((pan + 1) * np.pi / 4)
    out[i:i + n, 0] += sig[:n] * gain * left
    out[i:i + n, 1] += sig[:n] * gain * right

def piano(midi, length, vel=0.6):
    """Additive electric-acoustic piano: slightly stretched partials, each
    decaying faster the higher it is, a soft hammer click, and a damper release."""
    f0 = hz(midi)
    t = np.arange(int(SR * (length + 0.6))) / SR
    sig = np.zeros_like(t)
    brightness = 0.55 + 0.45 * vel
    for k in range(1, 9):
        f = f0 * k * (1 + 0.0004 * k * k)          # piano-like inharmonicity
        if f > SR / 2.2:
            break
        amp = (brightness ** (k - 1)) / k
        decay = 0.9 + 2.2 * k + f0 / 300
        sig += amp * np.sin(2 * np.pi * f * t + rng.uniform(0, 6.28)) * np.exp(-decay * t / 3)
    sig += 0.25 * np.sin(2 * np.pi * f0 * 1.003 * t) * np.exp(-1.2 * t)   # gentle chorus/beating
    attack = np.clip(t / 0.004, 0, 1)
    release = np.clip(1 - (t - length) / 0.5, 0, 1)
    click = rng.normal(0, 1, len(t)) * np.exp(-t / 0.002) * 0.08
    return (sig * attack * release + click) * vel * 0.35

def bass(midi, length, vel=0.8):
    """Upright-ish bass: plucked fundamental + a little 2nd/3rd harmonic."""
    f0 = hz(midi)
    t = np.arange(int(SR * (length + 0.15))) / SR
    body = np.sin(2 * np.pi * f0 * t) + 0.35 * np.sin(4 * np.pi * f0 * t) * np.exp(-6 * t) \
        + 0.12 * np.sin(6 * np.pi * f0 * t) * np.exp(-10 * t)
    env = np.clip(t / 0.008, 0, 1) * np.exp(-2.2 * t) * np.clip(1 - (t - length) / 0.12, 0, 1)
    thump = rng.normal(0, 1, len(t)) * np.exp(-t / 0.006) * 0.015
    return (body * env + thump) * vel * 0.22

def ride(vel=0.5, length=0.9):
    """Soft ride cymbal: high-passed noise with a metallic ring."""
    n = int(SR * length)
    t = np.arange(n) / SR
    noise = rng.normal(0, 1, n)
    hp = np.diff(noise, prepend=0)                  # crude high-pass
    ring = sum(np.sin(2 * np.pi * f * t) for f in (3150, 4870, 6230)) / 3
    return (hp * 0.6 + ring * 0.25) * np.exp(-t * 4.5) * vel * 0.06

def brush(vel=0.4, length=0.18):
    n = int(SR * length)
    t = np.arange(n) / SR
    return rng.normal(0, 1, n) * np.clip(t / 0.03, 0, 1) * np.exp(-t * 18) * vel * 0.05

# ── Harmony: | Gm9 C13 | Fmaj9 D7b9 | Gm9 C13 | Am7 D7 | Bbmaj7 C13sus | Fmaj9 |
# Rootless left-hand voicings around middle C; (bass root, voicing).
G_m9 = (note_name('G2'), chord('F3', 'A3', 'Bb3', 'D4'))
C13 = (note_name('C2'), chord('E3', 'A3', 'Bb3', 'D4'))
F_maj9 = (note_name('F2'), chord('E3', 'G3', 'A3', 'C4'))
D7b9 = (note_name('D2'), chord('Gb3', 'A3', 'C4', 'Eb4'))
A_m7 = (note_name('A2'), chord('G3', 'C4', 'E4'))
D7 = (note_name('D2'), chord('Gb3', 'C4', 'E4'))
D_m9 = (note_name('D2'), chord('F3', 'A3', 'C4', 'E4'))
Bb_maj7 = (note_name('Bb1'), chord('A3', 'D4', 'F4'))
C13sus = (note_name('C2'), chord('Bb3', 'D4', 'F4', 'A4'))

bars = [
    [G_m9, C13], [F_maj9, D7b9], [G_m9, C13], [A_m7, D7],
    [Bb_maj7, C13sus], [F_maj9],
]

LAST = len(bars) - 1
for b, chords in enumerate(bars):
    halves = len(chords)
    for h, (root, voicing) in enumerate(chords):
        beat0 = 0 if halves == 1 else 2 * h
        if b == LAST:
            # Final bar: one rolled, ringing chord with an F at the top.
            for i, m in enumerate(voicing + [note_name('F4'), note_name('A4')]):
                add(piano(m, 3.0, 0.36), swung(b, 0) + i * 0.035, pan=-0.2 + i * 0.08)
            add(bass(root, 2.6, 0.7), swung(b, 0), pan=-0.1)
            continue
        # Comping: Charleston-ish hits (on the beat, then the swung "and").
        hits = [(beat0, 0, 0.38, BEAT * 0.95), (beat0 + 1, 1, 0.28, BEAT * 0.7)]
        for beat, off, vel, length in hits:
            for i, m in enumerate(voicing):
                add(piano(m, length, vel * rng.uniform(0.9, 1.05)),
                    swung(b, beat, off) + i * 0.006 + rng.uniform(0, 0.008), pan=-0.25 + i * 0.12)
        # Walking bass, two beats per chord: the root, then a half step into
        # the next chord's root.
        nxt = bars[b][h + 1][0] if h + 1 < halves else bars[min(b + 1, LAST)][0][0]
        approach = nxt - 1 if nxt > root else nxt + 1
        for i, m in enumerate([root, approach]):
            add(bass(m, BEAT * 0.92, 0.75 if i == 0 else 0.6), swung(b, beat0 + i), pan=-0.1)

# ── Melody (right hand), sparse and singing; bars 2–5. (bar, beat, swung, note, beats long)
melody = [
    (1, 0, 0, 'A4', 1.5), (1, 1, 1, 'G4', 0.5), (1, 2, 0, 'E4', 1), (1, 3, 0, 'F4', 1),
    (2, 0, 1, 'D5', 1), (2, 1, 1, 'C5', 0.5), (2, 2, 0, 'Bb4', 1), (2, 3, 0, 'A4', 1),
    (3, 0, 0, 'C5', 1.5), (3, 1, 1, 'B4', 0.5), (3, 2, 0, 'C5', 0.5), (3, 2, 1, 'E5', 1.5),
    (4, 0, 0, 'F5', 1.5), (4, 1, 1, 'E5', 0.5), (4, 2, 0, 'D5', 1), (4, 3, 0, 'C5', 1),
]
for b, beat, off, n, beats in melody:
    add(piano(note_name(n), beats * BEAT, 0.44), swung(b, beat, off), pan=0.2, gain=1.3)

# ── Ride (spang-a-lang) and brushes on 2 & 4, every bar but the last.
for b in range(LAST):
    for beat in range(4):
        add(ride(0.22 if beat % 2 else 0.16), swung(b, beat), pan=0.35)
        if beat % 2:
            add(ride(0.1), swung(b, beat, 1), pan=0.35)
            add(brush(0.18), swung(b, beat), pan=-0.3)

# ── A large, warm room: convolution with a synthetic impulse response
# (decorrelated noise per side, ~1.9 s decay, darker as it fades).
def lounge_reverb(x, rt60=1.9, predelay=0.025, wet=0.42, dry=0.7):
    n = int(SR * (rt60 + 0.3))
    t = np.arange(n) / SR
    ir = np.zeros((n, 2))
    for ch in range(2):
        noise = rng.normal(0, 1, n)
        # Darken the tail: a moving average whose width grows with time.
        smooth = np.convolve(noise, np.ones(6) / 6, mode='same')
        ir[:, ch] = (noise * np.exp(-t * 9) + smooth * (1 - np.exp(-t * 9))) * np.exp(-6.9 * t / rt60)
    ir[: int(predelay * SR)] = 0
    ir /= np.sqrt(np.sum(ir ** 2, axis=0))
    size = 1 << int(np.ceil(np.log2(len(x) + n)))
    wet_sig = np.stack([np.fft.irfft(np.fft.rfft(x[:, ch], size) * np.fft.rfft(ir[:, ch], size), size)[: len(x)]
                        for ch in range(2)], axis=1)
    return x * dry + wet_sig * wet

out = lounge_reverb(out)

# Roll off sub-bass rumble (one-pole high-pass at ~60 Hz): phone speakers
# can't play it, and it would only eat headroom from the piano.
a = np.exp(-2 * np.pi * 60 / SR)
for ch in range(2):
    x = out[:, ch].copy()
    y = np.empty_like(x)
    prev_x = prev_y = 0.0
    for i in range(len(x)):
        prev_y = a * (prev_y + x[i] - prev_x)
        prev_x = x[i]
        y[i] = prev_y
    out[:, ch] = y

# Soften the top end (one-pole low-pass at ~4.5 kHz): warmer, further away.
a = np.exp(-2 * np.pi * 4500 / SR)
for ch in range(2):
    x = out[:, ch].copy()
    y = np.empty_like(x)
    prev = 0.0
    for i in range(len(x)):
        prev = (1 - a) * x[i] + a * prev
        y[i] = prev
    out[:, ch] = y

out = out[: int(SR * DUR)]
t = np.arange(len(out)) / SR
fade = np.clip(t / 0.3, 0, 1) * np.clip((DUR - t) / 1.2, 0, 1)
out *= fade[:, None]
# Background level: scale to a quiet RMS (≈ -38 LUFS for this material).
TARGET_RMS_DB = -40.5
rms = np.sqrt(np.mean(out ** 2))
out *= 10 ** (TARGET_RMS_DB / 20) / rms

# Faint room tone (soft, low hush) so it feels like a real space.
# Brown noise minus its slow drift (a moving average) = a soft low hush.
hush = np.cumsum(rng.normal(0, 1, (len(out), 2)), axis=0)
hush -= np.stack([np.convolve(hush[:, c], np.ones(2048) / 2048, mode='same') for c in range(2)], axis=1)
hush *= 10 ** (-70 / 20) / np.sqrt(np.mean(hush ** 2))
out += hush * fade[:, None]
out = np.clip(out, -0.95, 0.95)

with wave.open(ARGS.out, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((out * 32767).astype('<i2').tobytes())
print('wrote', ARGS.out, f'{len(out) / SR:.1f}s')
