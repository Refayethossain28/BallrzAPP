/**
 * Kokoro text-to-speech (82M parameters, Apache-2.0) on CPU with
 * onnxruntime-node: text → espeak-ng phonemes (the `phonemizer` package, a
 * WebAssembly build of espeak-ng) → Kokoro token ids → 24 kHz audio.
 *
 * Mirrors kokoro-onnx (github.com/thewh1teagle/kokoro-onnx) and kokoro-js:
 * the vocabulary in assets/vocab.json comes from kokoro-onnx's config, and
 * assets/af_heart.bin is the "Heart" voice (510 × 256 float32 style rows,
 * one per phoneme count). The int8 model (92 MB) is downloaded from the
 * kokoro-onnx release on first use and kept in /tmp while the instance lives.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MODEL_URL = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx';
const MODEL_SHA256 = '6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb';
const MODEL_PATH = '/tmp/kokoro-v1.0.int8.onnx';
const SAMPLE_RATE = 24000;
const MAX_TOKENS = 510;

const vocab = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'vocab.json'), 'utf8'));
let voice = null;
let session = null;

async function ensureModel() {
  if (fs.existsSync(MODEL_PATH)) return;
  const res = await fetch(MODEL_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`model download failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sum = crypto.createHash('sha256').update(buf).digest('hex');
  if (sum !== MODEL_SHA256) throw new Error('model download was corrupted');
  fs.writeFileSync(MODEL_PATH + '.part', buf);
  fs.renameSync(MODEL_PATH + '.part', MODEL_PATH);
}

async function load() {
  if (session) return;
  await ensureModel();
  const ort = require('onnxruntime-node');
  session = await ort.InferenceSession.create(MODEL_PATH);
  const raw = fs.readFileSync(path.join(__dirname, 'assets', 'af_heart.bin'));
  voice = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

const PUNCT = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

// Same clean-up as kokoro-js's phonemize() for American English.
async function phonemes(text) {
  const { phonemize } = await import('phonemizer');
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(PUNCT)) {
    if (m.index > last) parts.push({ punct: false, s: text.slice(last, m.index) });
    parts.push({ punct: true, s: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ punct: false, s: text.slice(last) });
  const out = (await Promise.all(parts.map(async (p) => p.punct ? p.s : (await phonemize(p.s, 'en-us')).join(' ')))).join('');
  return out.replace(/ʲ/g, 'j').replace(/r/g, 'ɹ').replace(/x/g, 'k').replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ')
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z')
    .replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di')
    .trim();
}

async function synth(text, speed) {
  const ort = require('onnxruntime-node');
  const ph = [...(await phonemes(text))].filter((c) => vocab[c] !== undefined).slice(0, MAX_TOKENS - 2);
  const ids = [0, ...ph.map((c) => vocab[c]), 0];
  const row = Math.max(0, Math.min(ph.length, MAX_TOKENS) - 1);
  const input = session.inputNames.includes('input_ids') ? 'input_ids' : 'tokens';
  const out = await session.run({
    [input]: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    style: new ort.Tensor('float32', voice.slice(row * 256, row * 256 + 256), [1, 256]),
    speed: new ort.Tensor('float32', Float32Array.from([speed]), [1]),
  });
  return out[session.outputNames[0]].data;
}

// Speaks `text` no longer than `maxSeconds`: a touch faster than normal, and
// faster still (up to 1.5×) if the line would run past its slot.
async function speak(text, maxSeconds) {
  await load();
  let speed = 1.1;
  let audio = await synth(text, speed);
  while (audio.length / SAMPLE_RATE > maxSeconds && speed < 1.5) {
    speed = Math.round((speed + 0.05) * 100) / 100;
    audio = await synth(text, speed);
  }
  return { wav: toWav(audio), seconds: audio.length / SAMPLE_RATE, speed };
}

function toWav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

module.exports = { speak, phonemes, SAMPLE_RATE };
