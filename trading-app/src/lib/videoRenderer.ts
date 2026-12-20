'use client'
import { fmtMoney, fmtR, winRate, type VideoItem } from './tradeVideo'

// Draws a trade's result video (1080×1920, 18 s) on a canvas and records it
// in the browser, music included, so nothing needs a video server. Scenes:
//   0–3 s    the call: pair, direction, when it was made
//   3–12.5 s the chart: candles from the plan to the result, with levels
//   12.5–15.5 s the result in R (and the demo account's profit or loss)
//   15.5–18 s the running record, wins and losses
// The footer says on every frame whether it is a demo trade or a
// hypothetical plan, and that it isn't financial advice.

export const W = 1080
export const H = 1920
export const DURATION = 18

export interface Candle { t: number; o: number; h: number; l: number; c: number }

const BG = '#0b0f1a'
const CARD = '#141927'
const LINE = '#232a3d'
const MUTED = '#8a93a8'
const GOLD = '#e6c27a'
const GREEN = '#22c55e'
const RED = '#ef4444'
const BLUE = '#60a5fa'
const FONT = '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif'

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x))
const ease = (x: number) => 1 - Math.pow(1 - clamp(x), 3)
const prog = (t: number, a: number, b: number) => ease((t - a) / (b - a))
const fade = (t: number, a: number, b: number, f = 0.4) => prog(t, a, a + f) * (1 - prog(t, b - f, b))

// ── Chart data ────────────────────────────────────────────────────────────

export interface ChartPlan {
  candles: Candle[]
  entryIdx: number   // first candle at or after the plan was made
  hitIdx: number     // candle where the result happened
  hit: 'tp' | 'sl' | 'close'
}

function merge(cs: Candle[]): Candle {
  return { t: cs[0].t, o: cs[0].o, c: cs[cs.length - 1].c, h: Math.max(...cs.map(k => k.h)), l: Math.min(...cs.map(k => k.l)) }
}

// Picks the candles to show and where the plan starts and ends on them. Long
// trades are merged into fewer, wider candles so the chart stays readable.
export function planChart(item: VideoItem, raw: Candle[], maxCandles = 70): ChartPlan | null {
  if (raw.length < 3) return null
  const made = Date.parse(item.createdAt)
  let entry = raw.findIndex(k => k.t + 3600_000 > made)
  if (entry < 0) return null
  // Where price first reached the target or the stop after the plan was made.
  let hit = -1, kind: ChartPlan['hit'] = 'close'
  for (let i = entry; i < raw.length; i++) {
    const k = raw[i]
    const tp = item.verdict === 'BUY' ? k.h >= item.takeProfit : k.l <= item.takeProfit
    const sl = item.verdict === 'BUY' ? k.l <= item.stopLoss : k.h >= item.stopLoss
    if (tp || sl) { hit = i; kind = tp && !sl ? 'tp' : sl && !tp ? 'sl' : item.outcome === 'win' ? 'tp' : 'sl'; break }
  }
  if (item.source === 'demo' && hit < 0) {
    const closed = Date.parse(item.settledAt)
    hit = raw.findIndex(k => k.t + 3600_000 > closed)
    if (hit < 0) hit = raw.length - 1
    kind = 'close'
  }
  if (hit < 0) hit = raw.length - 1
  const start = Math.max(0, entry - 24)
  const end = Math.min(raw.length, hit + 4)
  let cs = raw.slice(start, end)
  entry -= start; hit -= start
  const group = Math.ceil(cs.length / maxCandles)
  if (group > 1) {
    const merged: Candle[] = []
    for (let i = 0; i < cs.length; i += group) merged.push(merge(cs.slice(i, i + group)))
    cs = merged
    entry = Math.floor(entry / group); hit = Math.floor(hit / group)
  }
  return { candles: cs, entryIdx: entry, hitIdx: hit, hit: kind }
}

// ── Drawing helpers ───────────────────────────────────────────────────────

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string,
  { weight = 700, align = 'center' as CanvasTextAlign, alpha = 1, maxWidth }: { weight?: number; align?: CanvasTextAlign; alpha?: number; maxWidth?: number } = {}) {
  if (alpha <= 0) return
  g.save()
  g.globalAlpha = alpha
  g.fillStyle = color
  g.font = `${weight} ${size}px ${FONT}`
  g.textAlign = align
  g.textBaseline = 'alphabetic'
  g.fillText(s, x, y, maxWidth)
  g.restore()
}

// Word-wraps centred text; returns the y after the last line.
function wrap(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, maxWidth: number, alpha = 1, weight = 800) {
  g.font = `${weight} ${size}px ${FONT}`
  const words = s.split(' ')
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const test = line ? `${line} ${w}` : w
    if (g.measureText(test).width > maxWidth && line) { lines.push(line); line = w } else line = test
  }
  if (line) lines.push(line)
  lines.forEach((l, i) => text(g, l, x, y + i * size * 1.15, size, color, { weight, alpha }))
  return y + lines.length * size * 1.15
}

function pill(g: CanvasRenderingContext2D, s: string, cx: number, y: number, color: string, size = 30, alpha = 1) {
  g.save()
  g.globalAlpha = alpha
  g.font = `800 ${size}px ${FONT}`
  const w = g.measureText(s).width + size * 1.4, h = size * 1.7
  roundRect(g, cx - w / 2, y, w, h, h / 2)
  g.fillStyle = color + '26'
  g.fill()
  g.strokeStyle = color + '99'
  g.lineWidth = 3
  g.stroke()
  g.fillStyle = color
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(s, cx, y + h / 2 + 1)
  g.restore()
}

const dateFmt = (iso: string) => {
  const d = new Date(iso)
  return d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'
}

function held(item: VideoItem): string {
  const ms = Date.parse(item.settledAt) - Date.parse(item.createdAt)
  if (!(ms > 0)) return ''
  const h = Math.round(ms / 3600_000)
  if (h < 1) return 'in under an hour'
  if (h < 48) return `in ${h} hour${h === 1 ? '' : 's'}`
  return `in ${Math.round(h / 24)} days`
}

function priceFmt(v: number) {
  const a = Math.abs(v)
  return v.toFixed(a >= 1000 ? 2 : a >= 20 ? 3 : 5)
}

// ── Frame ─────────────────────────────────────────────────────────────────

export function drawFrame(g: CanvasRenderingContext2D, t: number, item: VideoItem, chart: ChartPlan | null, logo: HTMLImageElement | null) {
  const win = item.outcome === 'win'
  const accent = win ? GREEN : RED
  const sideCol = item.verdict === 'BUY' ? GREEN : RED

  g.fillStyle = BG
  g.fillRect(0, 0, W, H)
  const glow = g.createRadialGradient(W / 2, 260, 40, W / 2, 260, 900)
  glow.addColorStop(0, 'rgba(230,194,122,0.10)')
  glow.addColorStop(1, 'rgba(230,194,122,0)')
  g.fillStyle = glow
  g.fillRect(0, 0, W, H)

  // Brand bar and the result-type label (always on).
  if (logo?.complete && logo.naturalWidth) {
    g.save(); roundRect(g, 70, 96, 76, 76, 18); g.clip(); g.drawImage(logo, 70, 96, 76, 76); g.restore()
  }
  text(g, 'ApexFX', 166, 150, 44, '#fff', { align: 'left', weight: 800 })
  const label = item.source === 'demo'
    ? (item.auto ? 'AUTOPILOT · DEMO TRADE' : 'OANDA DEMO TRADE')
    : (item.auto ? 'AI AUTOPILOT RESULT' : 'AI PLAN RESULT')
  g.font = `800 26px ${FONT}`
  const lw = g.measureText(label).width + 40
  pill(g, label, W - 70 - lw / 2, 108, item.source === 'demo' ? BLUE : GOLD, 26)

  // Scene 1: the call.
  const a1 = fade(t, 0, 3.2)
  if (a1 > 0) {
    const y0 = 720 + (1 - prog(t, 0, 0.6)) * 40
    text(g, win ? 'The AI called it.' : 'Not every call wins.', W / 2, y0, 92, win ? GOLD : '#fff', { alpha: a1, weight: 800 })
    text(g, win ? 'Here’s the receipt.' : 'We post the losses too.', W / 2, y0 + 110, 56, '#cdd3df', { alpha: a1, weight: 600 })
    pill(g, `${item.verdict} ${item.instrument}`, W / 2, y0 + 240, sideCol, 56, a1)
    text(g, `${item.timeframe} · confidence ${item.confidence}`, W / 2, y0 + 440, 40, MUTED, { alpha: a1, weight: 600 })
    text(g, `Called ${dateFmt(item.createdAt)}`, W / 2, y0 + 500, 36, MUTED, { alpha: a1, weight: 500 })
  }

  // Scene 2: the chart.
  const a2 = fade(t, 3.0, 12.7)
  if (a2 > 0) {
    g.save()
    g.globalAlpha = a2
    const cx = 60, cy = 330, cw = W - 120, ch = 1040
    roundRect(g, cx, cy, cw, ch, 36)
    g.fillStyle = CARD
    g.fill()
    g.strokeStyle = LINE
    g.lineWidth = 2
    g.stroke()
    pill(g, item.verdict, cx + 90, cy + 34, sideCol, 32)
    text(g, item.instrument, cx + 170, cy + 82, 48, '#fff', { align: 'left', weight: 800 })
    text(g, item.timeframe, cx + cw - 40, cy + 82, 36, MUTED, { align: 'right', weight: 600 })
    drawChartArea(g, t, item, chart, { x: cx + 30, y: cy + 150, w: cw - 60, h: ch - 190 })
    g.restore()
    const sub = t < 7.5 ? 'Entry, target and stop: set when the call was made.' : 'Then real prices decided.'
    text(g, sub, W / 2, 1470, 40, '#cdd3df', { alpha: a2 * fade(t, t < 7.5 ? 3.4 : 7.5, t < 7.5 ? 7.6 : 12.7), weight: 600 })
  }

  // Scene 3: the result.
  const a3 = fade(t, 12.5, 15.7)
  if (a3 > 0) {
    const pop = 0.85 + 0.15 * prog(t, 12.5, 13.1)
    g.save()
    g.translate(W / 2, 840)
    g.scale(pop, pop)
    text(g, fmtR(item.r), 0, 0, 230, accent, { alpha: a3, weight: 900 })
    g.restore()
    text(g, win ? 'WIN' : 'LOSS', W / 2, 980, 72, accent, { alpha: a3, weight: 900 })
    let y = 1090
    if (item.source === 'demo' && item.demo) {
      text(g, `${fmtMoney(item.demo.pl, item.demo.currency)} on the demo account`, W / 2, y, 46, '#fff', { alpha: a3, weight: 700 })
      y += 64
      text(g, 'Practice money, real prices', W / 2, y, 36, MUTED, { alpha: a3, weight: 500 })
    } else {
      text(g, win ? 'Take profit hit' : 'Stop loss hit', W / 2, y, 46, '#fff', { alpha: a3, weight: 700 })
      y += 64
      text(g, 'The AI’s plan, scored on real prices', W / 2, y, 36, MUTED, { alpha: a3, weight: 500 })
    }
    const h = held(item)
    if (h) text(g, `Settled ${h}`, W / 2, y + 70, 36, MUTED, { alpha: a3, weight: 500 })
  }

  // Scene 4: the record.
  const a4 = prog(t, 15.4, 16.0)
  if (a4 > 0) {
    const r = item.record
    text(g, 'The record', W / 2, 640, 52, MUTED, { alpha: a4, weight: 700 })
    text(g, `This week ${r.weekWins}W · ${r.weekLosses}L`, W / 2, 780, 76, '#fff', { alpha: a4, weight: 800 })
    const wr = winRate(r)
    if (wr !== null) text(g, `All-time: ${wr}% wins over ${r.wins + r.losses} plans`, W / 2, 880, 44, '#cdd3df', { alpha: a4, weight: 600 })
    const y = wrap(g, 'Every result posted. Wins and losses.', W / 2, 1070, 66, GOLD, 900, a4)
    text(g, 'ApexFX · AI trade plans from any chart', W / 2, y + 70, 40, '#fff', { alpha: a4 * prog(t, 16.2, 16.8), weight: 700 })
  }

  // Footer (always on), above where TikTok's caption and buttons sit.
  const foot = item.source === 'demo' ? 'Demo account (practice money).' : 'Hypothetical result: no money was traded.'
  text(g, foot, W / 2, 1560, 30, MUTED, { weight: 600 })
  text(g, 'Not financial advice. Past results don’t guarantee future results.', W / 2, 1604, 28, MUTED, { weight: 500 })
}

function drawChartArea(g: CanvasRenderingContext2D, t: number, item: VideoItem, chart: ChartPlan | null,
  box: { x: number; y: number; w: number; h: number }) {
  const levels = [
    { v: item.takeProfit, col: GREEN, label: `TP ${priceFmt(item.takeProfit)}` },
    { v: item.entry, col: '#e5e7eb', label: `Entry ${priceFmt(item.entry)}` },
    { v: item.stopLoss, col: RED, label: `SL ${priceFmt(item.stopLoss)}` },
  ]
  const cs = chart?.candles ?? []
  const hiRaw = Math.max(...levels.map(l => l.v), ...cs.map(k => k.h))
  const loRaw = Math.min(...levels.map(l => l.v), ...cs.map(k => k.l))
  const padV = (hiRaw - loRaw) * 0.08
  const hi = hiRaw + padV, lo = loRaw - padV
  const y = (v: number) => box.y + ((hi - v) / (hi - lo)) * box.h
  const right = box.x + box.w - 200 // room for level labels

  // Candles before the call show at once; the rest play out to the result.
  const revealT = prog(t, 4.6, 10.6)
  let hitX = 0, hitY = 0
  if (chart) {
    const n = cs.length
    const step = (right - box.x) / n
    const after = chart.hitIdx - chart.entryIdx
    const shown = chart.entryIdx + Math.floor(revealT * (after + 1)) + (revealT >= 1 ? n - chart.hitIdx - 1 : 0)
    for (let i = 0; i < Math.min(n, shown + 1); i++) {
      const k = cs[i]
      const x = box.x + i * step + step / 2
      const col = k.c >= k.o ? GREEN : RED
      g.strokeStyle = col
      g.lineWidth = Math.max(2, step * 0.12)
      g.beginPath(); g.moveTo(x, y(k.h)); g.lineTo(x, y(k.l)); g.stroke()
      g.fillStyle = col
      const top = y(Math.max(k.o, k.c))
      g.fillRect(x - step * 0.32, top, step * 0.64, Math.max(3, Math.abs(y(k.o) - y(k.c))))
    }
    // Where the call was made.
    const ex = box.x + chart.entryIdx * step
    g.save()
    g.strokeStyle = GOLD + '88'
    g.setLineDash([6, 10])
    g.lineWidth = 2
    g.beginPath(); g.moveTo(ex, box.y); g.lineTo(ex, box.y + box.h); g.stroke()
    g.restore()
    text(g, 'Call made', ex + 12, box.y + 34, 28, GOLD, { align: 'left', weight: 700, alpha: prog(t, 3.6, 4.2) })
    hitX = box.x + chart.hitIdx * step + step / 2
    const hk = cs[chart.hitIdx]
    hitY = chart.hit === 'tp' ? y(item.takeProfit) : chart.hit === 'sl' ? y(item.stopLoss) : y(hk.c)
  } else {
    // No price history to hand: a plain path from entry to the result.
    const endV = item.outcome === 'win' ? item.takeProfit : item.stopLoss
    const x0 = box.x + 40, x1 = right - 20
    const p = revealT
    g.strokeStyle = '#cbd5e1'
    g.lineWidth = 6
    g.beginPath()
    g.moveTo(x0, y(item.entry))
    g.lineTo(x0 + (x1 - x0) * p, y(item.entry + (endV - item.entry) * p))
    g.stroke()
    hitX = x1; hitY = y(endV)
  }

  // Levels.
  const lp = prog(t, 3.6, 4.5)
  for (const l of levels) {
    const ly = y(l.v)
    g.save()
    g.strokeStyle = l.col
    g.lineWidth = 3
    g.setLineDash([14, 10])
    g.beginPath(); g.moveTo(box.x, ly); g.lineTo(box.x + (box.w) * lp, ly); g.stroke()
    g.restore()
    g.save()
    g.globalAlpha = lp
    g.font = `800 28px ${FONT}`
    g.textAlign = 'right'
    g.lineWidth = 8
    g.strokeStyle = CARD
    g.lineJoin = 'round'
    g.strokeText(l.label, box.x + box.w, ly - 12)
    g.fillStyle = l.col
    g.fillText(l.label, box.x + box.w, ly - 12)
    g.restore()
  }

  // The moment it settled.
  const hp = prog(t, 10.6, 11.2)
  if (hp > 0) {
    const col = item.outcome === 'win' ? GREEN : RED
    g.save()
    g.strokeStyle = col
    g.lineWidth = 6
    g.globalAlpha = hp
    g.beginPath(); g.arc(hitX, hitY, 20 + 26 * hp, 0, Math.PI * 2); g.stroke()
    g.restore()
    const msg = chart?.hit === 'close' ? 'CLOSED' : item.outcome === 'win' ? 'TARGET HIT' : 'STOPPED OUT'
    // In the empty band between the entry and the level that wasn't hit.
    const other = item.outcome === 'win' ? item.stopLoss : item.takeProfit
    pill(g, msg, box.x + box.w / 2, (y(item.entry) + y(other)) / 2 - 34, col, 40, hp)
  }
}

// ── Music ─────────────────────────────────────────────────────────────────

// Soft, slow electric-piano chords, kept quiet under the visuals.
// Also used under the diary's voiceover (diaryRenderer.ts), quieter and longer.
// Lounge piano jazz under every video: a swung trio (piano, walking bass,
// brushes) synthesised from scratch (no samples) by lounge_jazz.py in
// apexfx-marketing/tiktok-promo on the promo branch, so it is ours to use;
// one take for a win and a darker key for a loss. 20 s each.
export async function loadMusic(ac: BaseAudioContext, win: boolean): Promise<AudioBuffer | null> {
  try {
    const res = await fetch(win ? '/music/lounge-win.mp3' : '/music/lounge-loss.mp3')
    if (!res.ok) return null
    return await ac.decodeAudioData(await res.arrayBuffer())
  } catch {
    return null
  }
}

// Plays `music` (from loadMusic) from `start`, faded in and out to fit the
// video. The files are mastered to about -16 LUFS, so `level` 1 is full
// phone loudness and about 0.15 sits under a voice. Without the file
// (offline, or it failed to load) a soft synth chord bed plays instead, so
// a video is never silent.
export function scheduleMusic(ac: BaseAudioContext, out: AudioNode, start: number, win: boolean, duration = DURATION, level = 1,
  music: AudioBuffer | null = null) {
  if (!music) level *= 0.6
  const master = ac.createGain()
  master.gain.setValueAtTime(0, start)
  master.gain.linearRampToValueAtTime(level, start + (music ? 0.3 : 1.5))
  master.gain.setValueAtTime(level, start + duration - (music ? 1.2 : 2))
  master.gain.linearRampToValueAtTime(0, start + duration)
  if (music) {
    master.connect(out)
    const src = ac.createBufferSource()
    src.buffer = music
    src.connect(master)
    src.start(start)
    src.stop(start + duration + 0.05)
    return
  }
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 1800
  master.connect(lp)
  lp.connect(out)

  const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12)
  // Maj7 lounge progressions (MIDI notes); a darker turn for a loss.
  const prog_ = win
    ? [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]]
    : [[57, 60, 64, 67], [53, 57, 60, 64], [50, 53, 57, 60], [52, 56, 59, 62]]
  const bar = 4.5
  for (let i = 0; i * bar < duration; i++) {
    const chord = prog_[i % prog_.length]
    const t0 = start + i * bar
    chord.forEach((m, j) => note(hz(m), t0 + j * 0.06, bar * 0.95, 0.045))
    note(hz(chord[0] - 12), t0, bar * 0.9, 0.06)
    // A quiet melody note on the off-beat.
    note(hz(chord[(i + 2) % 4] + 12), t0 + bar / 2, 1.6, 0.02)
  }

  function note(f: number, t: number, len: number, vol: number) {
    if (t >= start + duration) return
    for (const [mult, v] of [[1, 1], [2, 0.25], [3, 0.08]] as const) {
      const o = ac.createOscillator()
      o.type = 'sine'
      o.frequency.value = f * mult
      const g = ac.createGain()
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(vol * v, t + 0.02)
      g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol * v * 0.25), t + len * 0.6)
      g.gain.linearRampToValueAtTime(0, t + len)
      o.connect(g)
      g.connect(master)
      o.start(t)
      o.stop(t + len + 0.05)
    }
  }
}

// ── Recording ─────────────────────────────────────────────────────────────

export function pickMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  // H.264 MP4 first (Safari, Chrome), then WebM; a plain "video/mp4" last,
  // as some browsers put VP9 inside it.
  const options = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
  return options.find(m => MediaRecorder.isTypeSupported(m)) ?? null
}

export async function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

// Plays the video on `canvas` in real time while recording it. Resolves with
// the finished file. Keep the screen on and the tab in front while it runs.
export async function recordVideo(canvas: HTMLCanvasElement, item: VideoItem, chart: ChartPlan | null,
  logo: HTMLImageElement | null, onProgress: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
  const mime = pickMime()
  if (!mime) throw new Error('This browser can’t record video. Use Safari or Chrome.')
  const g = canvas.getContext('2d')!
  drawFrame(g, 0, item, chart, logo)

  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ac = new AC()
  await ac.resume()
  const dest = ac.createMediaStreamDestination()
  const video = canvas.captureStream(30)
  const stream = new MediaStream([...video.getVideoTracks(), ...dest.stream.getAudioTracks()])
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 128_000 })
  const chunks: Blob[] = []
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
  const done = new Promise<void>(resolve => { rec.onstop = () => resolve() })

  const music = await loadMusic(ac, item.outcome === 'win')
  rec.start(250)
  const t0 = performance.now()
  scheduleMusic(ac, dest, ac.currentTime + 0.05, item.outcome === 'win', DURATION, 1, music)
  await new Promise<void>(resolve => {
    const frame = () => {
      const t = (performance.now() - t0) / 1000
      drawFrame(g, Math.min(t, DURATION), item, chart, logo)
      onProgress(Math.min(1, t / DURATION))
      if (t < DURATION + 0.2) requestAnimationFrame(frame)
      else resolve()
    }
    requestAnimationFrame(frame)
  })
  rec.stop()
  await done
  video.getTracks().forEach(tr => tr.stop())
  await ac.close().catch(() => {})
  const type = mime.split(';')[0]
  return { blob: new Blob(chunks, { type }), ext: type === 'video/mp4' ? 'mp4' : 'webm' }
}
