// Shared helpers for the ApexFX TikTok series. Each video page defines
// window.render(t) (t in seconds) using these; render.cjs captures frames.

const $ = id => document.getElementById(id)
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x))
const ease = x => { x = clamp(x); return 1 - Math.pow(1 - x, 3) }
const prog = (t, a, b) => ease((t - a) / (b - a))
// Fade in over [a, a+f], out over [b-f, b]; 0 outside.
const window_ = (t, a, b, f = 0.5) => prog(t, a, a + f) * (1 - prog(t, b - f, b))
const show = (id, on) => { $(id).style.display = on ? 'block' : 'none' }

// Deterministic candles. segments: [[count, drift per candle], ...]. The last
// close is shifted to `endAt` so plan levels sit on the chart.
function makeCandles(segments, { seed = 7, endAt, noise = 0.0007, wick = 0.00035 } = {}) {
  let s = seed
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  const out = []
  let p = 0
  for (const [count, drift] of segments) {
    for (let i = 0; i < count; i++) {
      const o = p, c = p + drift + (rnd() - 0.5) * noise
      out.push({ o, c, h: Math.max(o, c) + rnd() * wick, l: Math.min(o, c) - rnd() * wick }); p = c
    }
  }
  const shift = endAt - out[out.length - 1].c
  out.forEach(k => { k.o += shift; k.c += shift; k.h += shift; k.l += shift })
  return out
}

// Draws candles (the first `shown`) plus optional levels, zones and circles.
//   levels: [{ v, col, label, left, p }]   p = 0..1 draw progress
//   zones:  [{ from, to, col, p }]          shaded price band
//   marks:  [{ i, at: 'h'|'l', col, p }]    circle around candle i's high/low
function drawChart(svg, candles, shown, { W = 678, H = 540, levels = [], zones = [], marks = [], range = [] } = {}) {
  const pad = 80, left = 30
  const hi = Math.max(...range, ...candles.map(k => k.h))
  const lo = Math.min(...range, ...candles.map(k => k.l))
  const y = v => pad + (hi - v) / (hi - lo) * (H - pad - 40)
  const cw = (W - 60) / candles.length
  const x = i => left + i * cw + cw / 2
  let g = ''
  for (const z of zones) {
    if (!z.p) continue
    const top = y(Math.max(z.from, z.to)), h = Math.abs(y(z.from) - y(z.to))
    g += `<rect x="${left}" y="${top}" width="${(W - 60) * z.p}" height="${h}" fill="${z.col}" opacity="0.16"/>`
  }
  candles.slice(0, shown).forEach((k, i) => {
    const up = k.c >= k.o, col = up ? '#089981' : '#f23645'
    g += `<line x1="${x(i)}" x2="${x(i)}" y1="${y(k.h)}" y2="${y(k.l)}" stroke="${col}" stroke-width="3"/>`
    g += `<rect x="${x(i) - cw * 0.32}" y="${y(Math.max(k.o, k.c))}" width="${cw * 0.64}" height="${Math.max(3, Math.abs(y(k.o) - y(k.c)))}" fill="${col}" rx="2"/>`
  })
  for (const m of marks) {
    if (!m.p) continue
    const k = candles[m.i], cy = m.at === 'h' ? y(k.h) - 6 : y(k.l) + 6
    g += `<circle cx="${x(m.i)}" cy="${cy}" r="${26 * m.p}" fill="none" stroke="${m.col}" stroke-width="4" opacity="${m.p}"/>`
  }
  for (const l of levels) {
    if (!l.p) continue
    g += `<line x1="${left}" x2="${left + (W - 60) * l.p}" y1="${y(l.v)}" y2="${y(l.v)}" stroke="${l.col}" stroke-width="3" stroke-dasharray="12 8"/>`
    g += `<text x="${l.left ? 40 : W - 40}" y="${l.left ? y(l.v) + 32 : y(l.v) - 10}" fill="${l.col}" font-size="24" font-weight="700" stroke="#0d1220" stroke-width="8" stroke-linejoin="round" paint-order="stroke" text-anchor="${l.left ? 'start' : 'end'}" opacity="${l.p}">${l.label}</text>`
  }
  svg.innerHTML = g
}

function planCardHTML({ side, pair, entry, tp, sl, rr }) {
  return `<div class="top"><span class="badge ${side}">${side}</span><b>${pair}</b><span class="ex">Example</span></div>
    <div class="rows">
      <div class="row"><small>Entry</small><b>${entry}</b></div>
      <div class="row tp"><small>Take profit</small><b>${tp}</b></div>
      <div class="row sl"><small>Stop loss</small><b>${sl}</b></div>
      <div class="row"><small>Risk : reward</small><b>${rr}</b></div>
    </div>`
}

// The closing scene, shared by every video. Call ctaInit() once and
// ctaRender(t, start) each frame.
function ctaInit(line = 'AI trade plans from any chart') {
  const el = document.createElement('div')
  el.className = 'scene'; el.id = 'cta'
  el.innerHTML = `<img class="abs cta-icon" id="ctaIcon" src="../../apexfx-ios/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png">
    <div class="abs center cta-brand gold">APEXFX</div>
    <div class="abs center cta-line">${line}</div>
    <div class="abs center cta-sub">Free to try · 7-day Pro trial</div>
    <div class="abs cta-pill" id="ctaPill">Link in bio</div>`
  $('stage').appendChild(el)
}
function ctaRender(t, start) {
  show('cta', t >= start)
  const k = prog(t, start, start + 0.7)
  $('cta').style.opacity = k
  $('ctaIcon').style.transform = `scale(${0.8 + 0.2 * k})`
  $('ctaPill').style.transform = `scale(${1 + 0.035 * Math.sin(Math.max(0, t - start - 1.2) * 6)})`
}

function riskInit() {
  const el = document.createElement('div')
  el.className = 'abs center risk'
  el.textContent = 'AI-generated analysis for education, not financial advice. CFDs are complex and high-risk; you can lose money rapidly due to leverage.'
  $('stage').appendChild(el)
}

// Native look: wraps captions in TikTok-style text boxes, turns the pages'
// crossfades into hard cuts and adds a quick punch-in at each cut plus a slow
// push-in while a scene holds. render.cjs calls this after each render(t).
const CAPTION_SEL = '.hook, .step'
function wrapCaptions() {
  for (const el of document.querySelectorAll(CAPTION_SEL)) {
    const only = el.children.length === 1 && el.childNodes.length === 1 && el.firstElementChild.classList.contains('tt')
    if (!only && el.innerHTML.trim()) el.innerHTML = `<span class="tt">${el.innerHTML}</span>`
  }
}
const sceneEls = () => [...document.querySelectorAll('.scene')]
const opacityOf = el => el.style.display === 'none' || getComputedStyle(el).display === 'none' ? 0 :
  (el.style.opacity === '' ? 1 : +el.style.opacity)
// Which scene is on top at t: the most visible one (ties go to the later one).
function topScene() {
  let best = null, bo = 0
  for (const el of sceneEls()) { const o = opacityOf(el); if (o >= bo && o > 0) { best = el; bo = o } }
  return best
}
let cuts = null
function findCuts() {
  cuts = []
  let prev = null
  for (let i = 0; i <= 600; i++) {
    window.render(i / 30)
    const s = topScene(), id = s && s.id
    if (id !== prev) { cuts.push({ t: i / 30, id }); prev = id }
  }
}
window.postRender = function (t) {
  if (!cuts) { findCuts(); window.render(t) }
  wrapCaptions()
  // Hard cut: only the current scene shows, fully opaque.
  let cur = cuts[0]
  for (const c of cuts) if (c.t <= t + 1e-6) cur = c
  for (const el of sceneEls()) {
    const on = el.id === cur.id
    el.style.opacity = on ? 1 : 0
    if (!on) el.style.display = 'none'
  }
  // Punch-in for 0.2 s after a cut, then a slow push while the scene holds.
  const since = t - cur.t
  const punch = cur.t > 0 ? 0.06 * (1 - ease(since / 0.2)) : 0
  const push = 0.025 * clamp(since / 6)
  $('stage').style.transform = `scale(${1 + punch + push})`
}
