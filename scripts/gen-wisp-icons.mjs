#!/usr/bin/env node
/**
 * Generates the Wisp app icons as real PNGs with no image libraries, just
 * Node's built-in zlib (same minimal encoder as gen-sonar-icons.mjs).
 * Rasterizes the motif of wisp/icon.svg: a person standing in Wi-Fi arcs.
 *
 * Run: node scripts/gen-wisp-icons.mjs   (writes icon-180/192/512.png into wisp/)
 */
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'wisp');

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

/* ---- helpers ---- */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const BG = [0x07, 0x17, 0x1d], SKY = [0x6c, 0xc8, 0xff], AMBER = [0xf0, 0xb3, 0x54];
// design space is 512 × 512, same numbers as icon.svg
const LIMBS = [[256, 208, 256, 300], [204, 222, 308, 222], [204, 222, 186, 296], [308, 222, 326, 296], [256, 300, 216, 404], [256, 300, 296, 404]];
const JOINTS = [[204, 222], [308, 222], [256, 300], [186, 296], [326, 296], [216, 404], [296, 404]];
function segDist(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1, t = clamp(((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy), 0, 1);
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
}
function arcDist(px, py, r) { // upper arcs about (256,256), ±52° from straight up
  const dx = px - 256, dy = py - 256, lim = 52 * Math.PI / 180;
  const a = clamp(Math.atan2(dx, -dy), -lim, lim);
  return Math.hypot(dx - r * Math.sin(a), dy + r * Math.cos(a));
}

function render(N) {
  const rgba = Buffer.alloc(N * N * 4), k = 512 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const px = (x + 0.5) * k, py = (y + 0.5) * k, cov = (d) => clamp(0.5 - d / k, 0, 1);
    let c = BG;
    const mix = (to, a) => { c = c.map((v, i) => v + (to[i] - v) * a); };
    mix(SKY, 0.55 * cov(arcDist(px, py, 150) - 10));
    mix(SKY, 0.28 * cov(arcDist(px, py, 200) - 10));
    mix(SKY, cov(Math.min(...LIMBS.map((l) => segDist(px, py, l))) - 11));
    mix(SKY, cov(Math.hypot(px - 256, py - 164) - 34));
    mix(AMBER, cov(Math.min(...JOINTS.map(([jx, jy]) => Math.hypot(px - jx, py - jy))) - 16));
    // full-bleed square: iOS and Android both apply their own rounding
    rgba.set([...c.map(Math.round), 255], (y * N + x) * 4);
  }
  return encodePNG(N, rgba);
}
for (const n of [180, 192, 512]) {
  writeFileSync(join(OUT, `icon-${n}.png`), render(n));
  console.log(`wisp/icon-${n}.png`);
}
