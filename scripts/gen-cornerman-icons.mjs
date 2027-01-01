#!/usr/bin/env node
/**
 * Generates the Cornerman icons as PNGs with Node's built-in zlib only. Same
 * motif as cornerman/icon.svg: a blue and a red glove meeting over the ropes.
 * Full-bleed square, because iOS and Android apply their own corner mask.
 * Run: node scripts/gen-cornerman-icons.mjs
 */
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'cornerman');

/* ---- minimal PNG (RGBA, no palette) ---- */
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(N, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const stride = N * 4;
  const raw = Buffer.alloc((stride + 1) * N);
  for (let y = 0; y < N; y++) { raw[y * (stride + 1)] = 0; rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride); }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ---- the motif, as [ax, ay, bx, by, radius, colour] capsules in a 512 space ---- */
const BG = [0xdd, 0xe4, 0xe6], BLUE = [0x1b, 0x4f, 0xa8], RED = [0xc2, 0x24, 0x2d], WHITE = [255, 255, 255];
const SHAPES = [
  [-20, 366, 532, 366, 11, WHITE], [-20, 430, 532, 430, 11, WHITE],
  [92, 400, 176, 232, 43, BLUE], [420, 400, 336, 232, 43, RED],
  [172, 206, 172, 206, 92, BLUE], [340, 206, 340, 206, 92, RED],
  [256, 110, 256, 302, 7, BG],
];
function render(N) {
  const rgba = Buffer.alloc(N * N * 4), S = 512 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const px = (x + 0.5) * S, py = (y + 0.5) * S; let c = BG;
    for (const [ax, ay, bx, by, r, col] of SHAPES) {
      const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      const a = Math.max(0, Math.min(1, 0.5 - (Math.hypot(px - ax - dx * t, py - ay - dy * t) - r) / S));
      c = c.map((v, i) => v + (col[i] - v) * a);
    }
    rgba.set([...c.map(Math.round), 255], (y * N + x) * 4);
  }
  return encodePNG(N, rgba);
}
for (const n of [180, 192, 512]) { writeFileSync(join(OUT, `icon-${n}.png`), render(n)); console.log(`cornerman/icon-${n}.png`); }
