import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { OandaCandle } from './oanda'

// Draws a candlestick chart as a PNG, in the style of a trading platform
// screenshot, so the autopilot (src/server/autopilot.ts) can send the AI
// exactly the kind of image a user would. The text is drawn with a font
// bundled in assets/fonts (the server image has none of its own).

const W = 1280
const H = 800
const PAD = { left: 20, right: 110, top: 70, bottom: 46 }
const FONT = 'DejaVu Sans'

let fontsReady = false
function useBundledFont() {
  if (fontsReady) return
  const dir = path.join(process.cwd(), 'assets', 'fonts')
  const confDir = path.join('/tmp', 'apexfx-fontconfig')
  mkdirSync(path.join(confDir, 'cache'), { recursive: true })
  const conf = path.join(confDir, 'fonts.conf')
  writeFileSync(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${dir}</dir><cachedir>${path.join(confDir, 'cache')}</cachedir></fontconfig>`)
  // Read by fontconfig the first time sharp renders text.
  process.env.FONTCONFIG_FILE = conf
  fontsReady = true
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Decimal places to show: enough for the instrument's normal precision.
export function decimalsFor(price: number) {
  const a = Math.abs(price)
  return a >= 1000 ? 2 : a >= 20 ? 3 : 5
}

function niceStep(range: number, target: number) {
  const raw = range / target
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const n = raw / mag
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag
}

export function chartSvg(candles: OandaCandle[], title: string, timeframeLabel: string): string {
  const hi = Math.max(...candles.map(k => k.h))
  const lo = Math.min(...candles.map(k => k.l))
  const pad = (hi - lo) * 0.06 || hi * 0.001
  const top = hi + pad, bottom = lo - pad
  const plotW = W - PAD.left - PAD.right, plotH = H - PAD.top - PAD.bottom
  const y = (v: number) => PAD.top + ((top - v) / (top - bottom)) * plotH
  const step = plotW / candles.length
  const x = (i: number) => PAD.left + i * step + step / 2
  const dp = decimalsFor(candles[candles.length - 1].c)
  const last = candles[candles.length - 1]

  const parts: string[] = []
  parts.push(`<rect width="${W}" height="${H}" fill="#131722"/>`)

  // Price grid and axis.
  const gs = niceStep(top - bottom, 8)
  for (let v = Math.ceil(bottom / gs) * gs; v <= top; v += gs) {
    const gy = y(v)
    parts.push(`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${gy}" y2="${gy}" stroke="#2a2e39" stroke-width="1"/>`)
    parts.push(`<text x="${W - PAD.right + 10}" y="${gy + 5}" font-family="${FONT}" font-size="15" fill="#b2b5be">${v.toFixed(dp)}</text>`)
  }
  // Time axis: about eight labels.
  // Daily candles open at 5pm New York the evening before the day they
  // cover, so they're labelled with that day's date and no time.
  const every = Math.max(1, Math.round(candles.length / 8))
  const gap = Math.min(...candles.slice(1, 6).map((k, j) => k.t - candles[j].t)) // weekends aside
  const daily = candles.length > 1 && gap >= 20 * 3600_000
  for (let i = Math.floor(every / 2); i < candles.length; i += every) {
    const d = new Date(candles[i].t + (daily ? 12 * 3600_000 : 0))
    const day = `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`
    const label = daily ? day : `${day} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
    parts.push(`<line x1="${x(i)}" x2="${x(i)}" y1="${PAD.top}" y2="${H - PAD.bottom}" stroke="#2a2e39" stroke-width="1"/>`)
    parts.push(`<text x="${x(i)}" y="${H - 18}" font-family="${FONT}" font-size="14" fill="#787b86" text-anchor="middle">${label}</text>`)
  }

  // Candles.
  candles.forEach((k, i) => {
    const col = k.c >= k.o ? '#26a69a' : '#ef5350'
    const bodyTop = y(Math.max(k.o, k.c))
    const bodyH = Math.max(1, Math.abs(y(k.o) - y(k.c)))
    parts.push(`<line x1="${x(i)}" x2="${x(i)}" y1="${y(k.h)}" y2="${y(k.l)}" stroke="${col}" stroke-width="1.4"/>`)
    parts.push(`<rect x="${x(i) - step * 0.35}" y="${bodyTop}" width="${step * 0.7}" height="${bodyH}" fill="${col}"/>`)
  })

  // Last price line and tag.
  const ly = y(last.c)
  const lcol = last.c >= last.o ? '#26a69a' : '#ef5350'
  parts.push(`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${ly}" y2="${ly}" stroke="${lcol}" stroke-width="1" stroke-dasharray="3 3"/>`)
  parts.push(`<rect x="${W - PAD.right + 2}" y="${ly - 13}" width="${PAD.right - 6}" height="26" rx="3" fill="${lcol}"/>`)
  parts.push(`<text x="${W - PAD.right + 10}" y="${ly + 6}" font-family="${FONT}" font-size="15" font-weight="bold" fill="#fff">${last.c.toFixed(dp)}</text>`)

  // Header, like a platform's symbol bar.
  parts.push(`<text x="${PAD.left + 4}" y="36" font-family="${FONT}" font-size="24" font-weight="bold" fill="#d1d4dc">${esc(title)}</text>`)
  parts.push(`<text x="${PAD.left + 4 + title.length * 15 + 16}" y="36" font-family="${FONT}" font-size="20" fill="#787b86">· ${esc(timeframeLabel)} · OANDA</text>`)
  parts.push(`<text x="${PAD.left + 4}" y="58" font-family="${FONT}" font-size="15" fill="#787b86">O ${last.o.toFixed(dp)}  H ${last.h.toFixed(dp)}  L ${last.l.toFixed(dp)}  C ${last.c.toFixed(dp)}</text>`)

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${parts.join('')}</svg>`
}

export async function chartPng(candles: OandaCandle[], title: string, timeframeLabel: string): Promise<Buffer> {
  useBundledFont()
  const { default: sharp } = await import('sharp')
  return sharp(Buffer.from(chartSvg(candles, title, timeframeLabel))).png().toBuffer()
}
