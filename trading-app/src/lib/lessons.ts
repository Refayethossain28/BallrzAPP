// Learning from the track record. Every screenshot plan the AI makes is
// recorded and later scored against real prices (src/server/signals.ts).
// This turns those scored plans into a short brief that is given to Claude
// before each new analysis, so it can see how its past calls actually played
// out: which pairs and directions have worked, whether its confidence matched
// reality, which risk-to-reward targets got hit, and the reasoning behind its
// recent wins and losses.
//
// Pure functions only (no I/O), so they can be tested on their own.

import type { SignalDoc } from '@/server/signals'

// Below this many settled plans a group is noise, so it isn't reported.
export const MIN_GROUP = 5
// Below this many settled plans overall, no brief is given at all.
export const MIN_TOTAL = 10
const MAX_EXAMPLES = 4

interface WL { wins: number; losses: number }
interface Example {
  instrument: string
  timeframe: string
  verdict: 'BUY' | 'SELL'
  confidence: number
  rr: number | null
  date: string
  summary: string
  rationale: string[]
}

export interface Lessons {
  settled: number
  overall: WL & { avgR: number | null }
  expired: number
  byPairSide: Record<string, WL>        // "EUR/USD BUY"
  byPair: Record<string, WL>
  byTimeframe: Record<string, WL>
  byConfidence: Record<string, WL>      // "80-100", "65-79", "50-64", "0-49"
  byRR: Record<string, WL>              // "under 1.5", "1.5-2.5", "over 2.5"
  recentLosses: Example[]
  recentWins: Example[]
}

const num = (s: string) => parseFloat(String(s).replace(/[,\s]/g, ''))

function planRR(d: Pick<SignalDoc, 'entry' | 'takeProfit1' | 'stopLoss'>): number | null {
  const e = num(d.entry), tp = num(d.takeProfit1), sl = num(d.stopLoss)
  const risk = Math.abs(e - sl)
  if (![e, tp, sl].every(Number.isFinite) || risk === 0) return null
  return Math.abs(tp - e) / risk
}

export function normPair(s: string): string {
  return String(s).toUpperCase().replace(/\s/g, '').replace(/^([A-Z]{3})([A-Z]{3})$/, '$1/$2')
}

export function normTimeframe(s: string): string {
  const t = String(s).toLowerCase().replace(/\s+/g, '')
    .replace(/minutes?|mins?/, 'm').replace(/hours?|hrs?/, 'h')
    .replace(/^(daily|day)$/, '1d').replace(/^(weekly|week)$/, '1w')
  const unit = (n: number, u: string) => (u === 'm' && n >= 60 && n % 60 === 0 ? `${n / 60}h` : `${n}${u}`)
  let m = t.match(/^(\d+)([mhdw])$/)
  if (m) return unit(Number(m[1]), m[2])
  m = t.match(/^([mhdw])(\d+)$/)
  if (m) return unit(Number(m[2]), m[1])
  if (/^\d+$/.test(t)) return unit(Number(t), 'm')
  return t || 'unknown'
}

function confBucket(c: number): string {
  return c >= 80 ? '80-100' : c >= 65 ? '65-79' : c >= 50 ? '50-64' : '0-49'
}

function rrBucket(r: number | null): string | null {
  if (r === null) return null
  return r < 1.5 ? 'under 1.5' : r <= 2.5 ? '1.5-2.5' : 'over 2.5'
}

function add(map: Record<string, WL>, key: string | null, win: boolean) {
  if (!key) return
  const g = (map[key] ??= { wins: 0, losses: 0 })
  if (win) g.wins++
  else g.losses++
}

function example(d: SignalDoc): Example {
  return {
    instrument: normPair(d.instrument),
    timeframe: normTimeframe(d.timeframe),
    verdict: d.verdict as 'BUY' | 'SELL',
    confidence: d.confidence,
    rr: planRR(d),
    date: d.createdAt.slice(0, 10),
    summary: d.summary ?? '',
    rationale: d.rationale ?? [],
  }
}

export function buildLessons(docs: SignalDoc[]): Lessons {
  const settled = docs
    .filter(d => d.verdict !== 'NEUTRAL' && (d.outcome === 'tp1' || d.outcome === 'sl'))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

  const L: Lessons = {
    settled: settled.length,
    overall: { wins: 0, losses: 0, avgR: null },
    expired: docs.filter(d => d.outcome === 'expired').length,
    byPairSide: {}, byPair: {}, byTimeframe: {}, byConfidence: {}, byRR: {},
    recentLosses: [], recentWins: [],
  }

  let rSum = 0, rN = 0
  for (const d of settled) {
    const win = d.outcome === 'tp1'
    const pair = normPair(d.instrument)
    const rr = planRR(d)
    if (win) L.overall.wins++
    else L.overall.losses++
    if (rr !== null) { rSum += win ? rr : -1; rN++ }
    add(L.byPair, pair, win)
    add(L.byPairSide, `${pair} ${d.verdict}`, win)
    add(L.byTimeframe, normTimeframe(d.timeframe), win)
    add(L.byConfidence, confBucket(d.confidence), win)
    add(L.byRR, rrBucket(rr), win)
    // Examples are only useful with the reasoning attached.
    if (d.summary) {
      const list = win ? L.recentWins : L.recentLosses
      if (list.length < MAX_EXAMPLES) list.push(example(d))
    }
  }
  L.overall.avgR = rN ? rSum / rN : null
  return L
}

const pct = (g: WL) => `${Math.round((100 * g.wins) / (g.wins + g.losses))}% (${g.wins}W/${g.losses}L)`

function table(map: Record<string, WL>, label: string, order?: string[]): string | null {
  const keys = (order ?? Object.keys(map).sort((a, b) => (map[b].wins + map[b].losses) - (map[a].wins + map[a].losses)))
    .filter(k => map[k] && map[k].wins + map[k].losses >= MIN_GROUP)
    .slice(0, 12)
  if (!keys.length) return null
  return `${label}:\n` + keys.map(k => `- ${k}: ${pct(map[k])}`).join('\n')
}

function exampleLine(e: Example): string {
  const rr = e.rr === null ? '' : `, target ${e.rr.toFixed(1)}R`
  const why = e.rationale.length ? ` Reasons given: ${e.rationale.join('; ')}` : ''
  return `- ${e.date} ${e.verdict} ${e.instrument} ${e.timeframe}, confidence ${e.confidence}${rr}: "${e.summary}".${why}`
}

// The brief for the screenshot analyser (any instrument), or for one pair
// when `pair` is given (the dashboard). Null when there's too little history
// to say anything reliable.
export function lessonsBrief(L: Lessons | null, pair?: string): string | null {
  if (!L || L.settled < MIN_TOTAL) return null
  const lines: string[] = []
  const o = L.overall
  lines.push(
    `Your past trade plans, scored against real prices afterwards (take profit 1 hit first = win, stop loss hit first = loss): ` +
    `${L.settled} settled, win rate ${pct(o)}` +
    (o.avgR !== null ? `, average result ${o.avgR >= 0 ? '+' : ''}${o.avgR.toFixed(2)}R per plan` : '') +
    (L.expired ? `; ${L.expired} more expired without hitting either level` : '') + '.',
  )

  if (pair) {
    const p = normPair(pair)
    const parts = [p, `${p} BUY`, `${p} SELL`]
      .filter(k => { const g = L.byPair[k] ?? L.byPairSide[k]; return g && g.wins + g.losses >= MIN_GROUP })
      .map(k => `- ${k}: ${pct(L.byPair[k] ?? L.byPairSide[k])}`)
    if (!parts.length) return null // nothing specific to this pair yet
    lines.push(`For this pair:\n${parts.join('\n')}`)
  } else {
    for (const t of [
      table(L.byPairSide, 'By instrument and direction'),
      table(L.byTimeframe, 'By chart timeframe'),
    ]) if (t) lines.push(t)
  }
  for (const t of [
    table(L.byConfidence, 'By the confidence you gave', ['80-100', '65-79', '50-64', '0-49']),
    table(L.byRR, 'By the risk-to-reward of take profit 1', ['under 1.5', '1.5-2.5', 'over 2.5']),
  ]) if (t) lines.push(t)

  if (!pair) {
    if (L.recentLosses.length) lines.push('Recent plans that LOST:\n' + L.recentLosses.map(exampleLine).join('\n'))
    if (L.recentWins.length) lines.push('Recent plans that WON:\n' + L.recentWins.map(exampleLine).join('\n'))
  }
  return lines.join('\n\n')
}

// How the model should use the brief. Kept with the brief so both stay in step.
export const LESSONS_GUIDE = `You will be shown your own scored track record before the chart.
Learn from it, but judge THIS chart on its own evidence:
- Calibrate confidence to what has actually happened: if plans you rated 80+ have won far less
  often than that, rate similar setups lower.
- Where a kind of setup (instrument and direction, timeframe, or reasoning pattern) has mostly lost,
  require clearly stronger evidence before repeating it, or prefer NEUTRAL; say so in keyRisks.
- If stops in losing plans look too tight, or targets too far, adjust the levels you choose.
- Where a kind of setup has worked, you may lean on it, but never force a trade the chart doesn't show.
- Small groups are noise: only groups of ${MIN_GROUP}+ settled plans are listed. Past results do not
  guarantee future ones.
- When the track record changed your call or your levels, add one rationale point saying how.`
