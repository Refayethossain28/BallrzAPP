'use client'
import { DIARY_DURATION, DIARY_SCENES, fmtMoney, fmtSigned, summary, todayNote, type DiaryStats } from './diary'
import { loadMusic, pickMime, scheduleMusic } from './videoRenderer'

// Draws the daily diary video (1080×1920, 20 s) on a canvas and records it in
// the browser with the voiceover and music, in the TikTok series' native look:
// TikTok Sans in white caption boxes, outlined statement text, a flat dark
// screen, hard cuts with a short punch-in. Scenes follow DIARY_SCENES.

export const W = 1080
export const H = 1920

const BG = '#0e0f12'
const CARD = '#16181d'
const LINE = '#23262d'
const MUTED = '#8b909c'
const GREEN = '#089981'
const RED = '#f23645'
const YELLOW = '#ffd23f'
const FONT = '"TikTok Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x))
const ease = (x: number) => 1 - Math.pow(1 - clamp(x), 3)
const prog = (t: number, a: number, b: number) => ease((t - a) / (b - a))

// Loads the caption font once; drawing falls back to the system font if it fails.
let fontsReady: Promise<void> | null = null
export function loadDiaryFonts(): Promise<void> {
  fontsReady ??= (async () => {
    try {
      for (const w of [700, 800]) {
        const f = new FontFace('TikTok Sans', `url(/fonts/tiktok-sans-latin-${w}-normal.woff2)`, { weight: String(w) })
        document.fonts.add(await f.load())
      }
    } catch { /* system font */ }
  })()
  return fontsReady
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath()
}

function wrapWords(g: CanvasRenderingContext2D, s: string, maxW: number): string[] {
  const out: string[] = []; let cur = ''
  for (const w of s.split(' ')) {
    const next = cur ? cur + ' ' + w : w
    if (g.measureText(next).width > maxW && cur) { out.push(cur); cur = w } else cur = next
  }
  if (cur) out.push(cur)
  return out
}

// TikTok's "background" text: each line in its own white box. Words in
// `hi` are drawn in gold.
function boxText(g: CanvasRenderingContext2D, s: string, y: number, size: number, hi: string[] = []) {
  g.font = `800 ${size}px ${FONT}`
  const lines = wrapWords(g, s, W - 200)
  const lh = size * 1.42
  lines.forEach((line, i) => {
    const w = g.measureText(line).width
    const x = (W - w) / 2, top = y + i * lh
    g.fillStyle = '#fff'; roundRect(g, x - 24, top - size * 0.12, w + 48, size * 1.3, 16); g.fill()
    let cx = x
    for (const word of line.split(' ')) {
      g.fillStyle = hi.some(h => word.includes(h)) ? '#a5741a' : '#111'
      g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(word, cx, top)
      cx += g.measureText(word + ' ').width
    }
  })
  return lines.length * lh
}

// White (or coloured) words with a black outline: TikTok's "classic" style.
function outlined(g: CanvasRenderingContext2D, s: string, y: number, size: number, color = '#fff', maxW = W - 180) {
  g.font = `800 ${size}px ${FONT}`
  g.textAlign = 'center'; g.textBaseline = 'top'; g.lineJoin = 'round'
  const lines = wrapWords(g, s, maxW)
  lines.forEach((line, i) => {
    const yy = y + i * size * 1.2
    g.lineWidth = size * 0.14; g.strokeStyle = '#000'; g.strokeText(line, W / 2, yy)
    g.fillStyle = color; g.fillText(line, W / 2, yy)
  })
  return lines.length * size * 1.2
}

function plain(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left', weight = 700) {
  g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(s, x, y)
}

function card(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.fillStyle = CARD; roundRect(g, x, y, w, h, 22); g.fill()
  g.strokeStyle = LINE; g.lineWidth = 2; g.stroke()
}

type Scene = keyof typeof DIARY_SCENES
function sceneAt(t: number): Scene {
  if (t >= DIARY_SCENES.cta[0] + 0.2) return 'cta'
  const order: Scene[] = ['hook', 'account', 'today', 'open', 'outro']
  return order.find(s => t < DIARY_SCENES[s][1]) ?? 'outro'
}

export function drawDiaryFrame(g: CanvasRenderingContext2D, t: number, s: DiaryStats, logo: HTMLImageElement | null) {
  const scene = sceneAt(t)
  const startAt = scene === 'cta' ? DIARY_SCENES.cta[0] + 0.2 : DIARY_SCENES[scene][0]
  const since = t - startAt
  // A quick punch-in at each cut, then a slow push while the scene holds.
  const zoom = 1 + (startAt > 0 ? 0.06 * (1 - ease(since / 0.2)) : 0) + 0.025 * clamp(since / 6)

  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = BG; g.fillRect(0, 0, W, H)
  g.setTransform(zoom, 0, 0, zoom, (W - W * zoom) / 2, (H - H * zoom) * 0.42)
  const { change, changePct, todayPL, wins, losses } = summary(s)
  const cur = s.currency

  if (scene === 'hook') {
    outlined(g, `DAY ${s.day}`, 340, 150, YELLOW)
    const amount = fmtMoney(s.startBalance, cur, 0)
    boxText(g, `Letting an AI trade a ${amount} account`, 610, 80, [amount])
    if (t > 1.1) outlined(g, '(demo account. practice money.)', 1010, 44)
  }

  if (scene === 'account') {
    boxText(g, 'The account', 200, 50)
    card(g, 100, 370, 880, 640)
    plain(g, 'OANDA demo · balance', 140, 425, 30, MUTED)
    const k = prog(t, 3.6, 4.8)
    const shown = s.startBalance + (s.balance - s.startBalance) * k
    plain(g, fmtMoney(k >= 1 ? s.balance : shown, cur), 140, 530, 104, '#fff', 'left', 800)
    const rows: [string, string, string][] = [
      ['Since day 1', fmtSigned(change, cur), change > 0 ? GREEN : change < 0 ? RED : '#fff'],
      ['Today', s.closed.length ? fmtSigned(todayPL, cur) : '—', todayPL > 0 ? GREEN : todayPL < 0 ? RED : '#fff'],
      ['Open trades', String(s.openTrades), '#fff'],
    ]
    rows.forEach(([a, b, c], i) => {
      const y = 680 + i * 100
      g.fillStyle = LINE; g.fillRect(140, y - 50, 800, 2)
      plain(g, a, 140, y, 38, MUTED, 'left', 700)
      if (t > 5.0 + i * 0.25) plain(g, b, 940, y, 40, c, 'right', 800)
    })
    if (t > 5.9) outlined(g, `${change >= 0 ? '+' : '−'}${Math.abs(changePct).toFixed(2)}% since day 1`, 1100, 54, change > 0 ? '#3fd6a8' : change < 0 ? '#ff6b7d' : '#fff')
  }

  if (scene === 'today') {
    boxText(g, 'Today', 200, 50)
    if (s.closed.length) {
      const rows = s.closed.slice(0, 5)
      card(g, 100, 370, 880, 70 + rows.length * 116)
      rows.forEach((tr, i) => {
        if (t < 7.8 + i * 0.3) return
        const y = 430 + i * 116
        g.fillStyle = BG; roundRect(g, 130, y - 46, 820, 96, 16); g.fill()
        const col = tr.side === 'BUY' ? GREEN : RED
        g.strokeStyle = col; g.lineWidth = 3; roundRect(g, 156, y - 24, 98, 48, 10); g.stroke()
        plain(g, tr.side, 205, y + 1, 28, col, 'center', 800)
        plain(g, tr.instrument, 280, y, 38, '#fff', 'left', 800)
        const pc = tr.pl > 0 ? GREEN : tr.pl < 0 ? RED : MUTED
        plain(g, fmtSigned(tr.pl, cur), 920, y, 36, pc, 'right', 800)
      })
      const more = s.closed.length - rows.length
      const yb = 370 + 70 + rows.length * 116 + 60
      if (t > 9.6) outlined(g, `${wins} win${wins === 1 ? '' : 's'} · ${losses} loss${losses === 1 ? '' : 'es'}${more > 0 ? ` · ${more} more` : ''}`, yb, 54)
    } else {
      card(g, 100, 370, 880, 420)
      plain(g, s.opened ? `${s.opened} new trade${s.opened === 1 ? '' : 's'}` : 'No trades', W / 2, 500, 80, '#fff', 'center', 800)
      plain(g, s.opened ? 'none closed yet' : 'it passed on every setup', W / 2, 600, 40, MUTED, 'center', 700)
      if (s.charts) plain(g, `${s.charts.toLocaleString('en-GB')} charts checked`, W / 2, 690, 36, MUTED, 'center', 700)
    }
  }

  if (scene === 'open') {
    boxText(g, 'Going into tomorrow', 200, 50)
    card(g, 190, 420, 700, 440)
    plain(g, String(s.openTrades), W / 2, 590, 200, s.openTrades ? '#8ab4ff' : MUTED, 'center', 800)
    plain(g, s.openTrades === 1 ? 'trade still open' : 'trades still open', W / 2, 760, 44, MUTED, 'center', 700)
    const note = todayNote(s)
    if (note && t > DIARY_SCENES.open[0] + 0.5) outlined(g, note.screen, 1000, 50)
  }

  if (scene === 'outro') {
    const h = outlined(g, s.day < 30 ? 'Up or down after 30 days?' : 'Every day posted. Wins and losses.', 640, 84)
    outlined(g, `Follow for Day ${s.nextDay}.`, 640 + h + 10, 84, YELLOW)
  }

  if (scene === 'cta') {
    const k = prog(t, DIARY_SCENES.cta[0] + 0.2, DIARY_SCENES.cta[0] + 0.8)
    g.globalAlpha = k
    if (logo) { g.save(); roundRect(g, 390, 470, 300, 300, 60); g.clip(); g.drawImage(logo, 390, 470, 300, 300); g.restore() }
    plain(g, 'APEXFX', W / 2, 880, 84, '#fff', 'center', 800)
    plain(g, 'Follow the AI’s live record', W / 2, 1000, 50, '#fff', 'center', 700)
    g.fillStyle = '#fe2c55'; roundRect(g, 290, 1100, 500, 110, 14); g.fill()
    plain(g, 'Link in bio', W / 2, 1157, 44, '#fff', 'center', 800)
    g.globalAlpha = 1
  }

  // On every frame: what this is.
  g.setTransform(1, 0, 0, 1, 0, 0)
  plain(g, 'OANDA DEMO ACCOUNT · PRACTICE MONEY', W / 2, 1460, 26, MUTED, 'center', 700)
  plain(g, 'AI-generated, for education. Not financial advice. CFDs are high-risk.', W / 2, 1500, 24, MUTED, 'center', 700)
}

export interface VoiceLine { start: number; buffer: AudioBuffer }

// Decodes the spoken lines (WAV, base64) for the recording.
export async function decodeVoice(lines: { start: number; wav: string }[]): Promise<VoiceLine[]> {
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ac = new AC()
  try {
    return await Promise.all(lines.map(async l => {
      const bytes = Uint8Array.from(atob(l.wav), c => c.charCodeAt(0))
      return { start: l.start, buffer: await ac.decodeAudioData(bytes.buffer) }
    }))
  } finally {
    await ac.close().catch(() => {})
  }
}

// Plays the video on `canvas` in real time while recording it, voice and
// music included. Keep the screen on and the page in front while it runs.
export async function recordDiaryVideo(canvas: HTMLCanvasElement, s: DiaryStats, logo: HTMLImageElement | null,
  voice: VoiceLine[], onProgress: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
  const mime = pickMime()
  if (!mime) throw new Error('This browser can’t record video. Use Safari or Chrome.')
  await loadDiaryFonts()
  const g = canvas.getContext('2d')!
  drawDiaryFrame(g, 0, s, logo)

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

  const win = summary(s).todayPL >= 0
  const music = await loadMusic(ac, win)
  rec.start(250)
  const t0 = performance.now()
  const a0 = ac.currentTime + 0.05
  // A compressor on the mix brings it up to a phone-friendly loudness; the
  // music sits lower when there's a voice over it.
  const bus = ac.createDynamicsCompressor()
  bus.threshold.value = -24; bus.knee.value = 6; bus.ratio.value = 4; bus.attack.value = 0.005; bus.release.value = 0.2
  const makeup = ac.createGain(); makeup.gain.value = 1.0
  bus.connect(makeup); makeup.connect(dest)
  scheduleMusic(ac, bus, a0, win, DIARY_DURATION, voice.length ? 0.15 : 1, music)
  const vg = ac.createGain(); vg.gain.value = 1.2; vg.connect(bus)
  for (const v of voice) {
    const src = ac.createBufferSource(); src.buffer = v.buffer; src.connect(vg); src.start(a0 + v.start)
  }
  await new Promise<void>(resolve => {
    const frame = () => {
      const t = (performance.now() - t0) / 1000
      drawDiaryFrame(g, Math.min(t, DIARY_DURATION), s, logo)
      onProgress(Math.min(1, t / DIARY_DURATION))
      if (t < DIARY_DURATION + 0.2) requestAnimationFrame(frame)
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
