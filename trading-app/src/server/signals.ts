import { adminDb } from './admin'
import { isMetal, scoreTrades, spotOnly, MAX_TRADE_AGE_DAYS } from '@/lib/scoring'
import { oandaSpot } from './spotCandles'
import { oandaConfigured } from './oanda'
import type { ScreenshotAnalysis } from '@/lib/types'
import { buildLessons, type Lessons } from '@/lib/lessons'

// Public track record. Every screenshot trade plan the AI produces is
// recorded HERE, by the server, at the moment it's made: users can't add,
// edit or delete these (apexfx_signals is server-only, no client rule
// matches it), and nothing is picked out. No account is linked to a record.
//
// Outcomes are scored by the server against hourly price history with the
// same rules as the journal (src/lib/scoring.ts): TP1 touched first = win,
// stop loss first = loss, a candle spanning both stays open. A plan still
// open after MAX_TRADE_AGE_DAYS is "expired" and counts as neither.

const COLLECTION = 'apexfx_signals'
const CACHE_MS = 15 * 60 * 1000
const MAX_LOAD = 3000

type Outcome = 'open' | 'tp1' | 'sl' | 'expired' | 'no_trade'

export interface SignalDoc {
  createdAt: string
  instrument: string
  timeframe: string
  verdict: 'BUY' | 'SELL' | 'NEUTRAL'
  confidence: number
  entry: string
  takeProfit1: string
  stopLoss: string
  outcome: Outcome
  scoredAt?: string
  // The AI's own reasoning, kept so later analyses can learn from what
  // worked and what didn't (see lessons.ts). Older records don't have it.
  summary?: string
  rationale?: string[]
  // 'autopilot': the app scanned this chart on its own (src/server/autopilot.ts)
  // to build the record faster. Missing on plans from users' screenshots.
  source?: 'autopilot'
  // Gold/silver plans scored with spot prices. Plans settled before 21 Dec
  // 2026 were scored against futures; each was re-checked once with spot
  // (recheckedAt), and previousOutcome keeps the old result where it changed.
  priceSource?: 'oanda-spot'
  recheckedAt?: string
  previousOutcome?: Outcome
}

const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n)

// Returns the record's id (null when nothing was recorded).
export async function recordSignal(plan: ScreenshotAnalysis, opts: { source?: 'autopilot' } = {}): Promise<string | null> {
  if (!plan.isChart) return null
  const doc: SignalDoc = {
    createdAt: new Date().toISOString(),
    instrument: plan.instrument,
    timeframe: plan.timeframe,
    verdict: plan.verdict,
    confidence: plan.confidence,
    entry: plan.entry,
    takeProfit1: plan.takeProfit1,
    stopLoss: plan.stopLoss,
    outcome: plan.verdict === 'NEUTRAL' ? 'no_trade' : 'open',
    summary: clip(plan.summary, 240),
    rationale: (plan.rationale ?? []).slice(0, 4).map(r => clip(r, 200)),
    ...(opts.source ? { source: opts.source } : {}),
  }
  const ref = await adminDb().collection(COLLECTION).add(doc)
  return ref.id
}

export interface PublicResults {
  since: string | null
  plans: number             // BUY/SELL plans
  noTrade: number           // NEUTRAL verdicts
  wins: number
  losses: number
  open: number
  expired: number
  winRate: number | null    // wins / (wins + losses)
  avgR: number | null       // average result per settled plan, in R (risk units)
  last30: { wins: number; losses: number }
  byPair: Array<{ instrument: string; wins: number; losses: number }>
  recent: Array<{ instrument: string; timeframe: string; verdict: 'BUY' | 'SELL'; outcome: 'tp1' | 'sl'; date: string; r: number | null; auto: boolean }>
  // The same figures split by where the plan came from, always shown apart.
  bySource: { screenshots: SourceStats; autopilot: SourceStats }
  // The gold-scoring correction, shown on the results page.
  correction: { rechecked: number; changed: number } | null
  updatedAt: string
}

export interface SourceStats { plans: number; wins: number; losses: number; winRate: number | null; avgR: number | null }

const num = (s: string) => parseFloat(String(s).replace(/[,\s]/g, ''))

// Reward-to-risk of TP1 from the plan's own levels (a win earns this many R).
export function rewardR(s: Pick<SignalDoc, 'entry' | 'takeProfit1' | 'stopLoss'>): number | null {
  const entry = num(s.entry), tp = num(s.takeProfit1), sl = num(s.stopLoss)
  const risk = Math.abs(entry - sl), reward = Math.abs(tp - entry)
  if (![entry, tp, sl].every(Number.isFinite) || risk === 0) return null
  return reward / risk
}

function sourceStats(docs: SignalDoc[]): SourceStats {
  const plans = docs.filter(d => d.verdict !== 'NEUTRAL')
  const settled = plans.filter(d => d.outcome === 'tp1' || d.outcome === 'sl')
  const wins = settled.filter(d => d.outcome === 'tp1').length
  let rSum = 0, rCount = 0
  for (const d of settled) {
    const r = rewardR(d)
    if (r === null) continue
    rSum += d.outcome === 'tp1' ? r : -1
    rCount++
  }
  return {
    plans: plans.length, wins, losses: settled.length - wins,
    winRate: settled.length ? wins / settled.length : null,
    avgR: rCount ? rSum / rCount : null,
  }
}

export function summarize(docs: SignalDoc[], now = Date.now()): PublicResults {
  const plans = docs.filter(d => d.verdict !== 'NEUTRAL')
  const settled = plans.filter(d => d.outcome === 'tp1' || d.outcome === 'sl')
  const wins = settled.filter(d => d.outcome === 'tp1').length
  const losses = settled.length - wins

  let rSum = 0, rCount = 0
  for (const d of settled) {
    const r = rewardR(d)
    if (r === null) continue
    rSum += d.outcome === 'tp1' ? r : -1
    rCount++
  }

  const cutoff = now - 30 * 86400_000
  const recent30 = settled.filter(d => Date.parse(d.createdAt) >= cutoff)

  const pairs = new Map<string, { wins: number; losses: number }>()
  for (const d of settled) {
    const key = d.instrument.toUpperCase()
    const p = pairs.get(key) ?? { wins: 0, losses: 0 }
    if (d.outcome === 'tp1') p.wins++
    else p.losses++
    pairs.set(key, p)
  }

  const sorted = [...settled].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  const oldest = docs.reduce<string | null>((min, d) => (!min || d.createdAt < min ? d.createdAt : min), null)

  return {
    since: oldest,
    plans: plans.length,
    noTrade: docs.length - plans.length,
    wins,
    losses,
    open: plans.filter(d => d.outcome === 'open').length,
    expired: plans.filter(d => d.outcome === 'expired').length,
    winRate: settled.length ? wins / settled.length : null,
    avgR: rCount ? rSum / rCount : null,
    last30: {
      wins: recent30.filter(d => d.outcome === 'tp1').length,
      losses: recent30.filter(d => d.outcome === 'sl').length,
    },
    byPair: Array.from(pairs.entries())
      .map(([instrument, p]) => ({ instrument, ...p }))
      .sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses))
      .slice(0, 8),
    recent: sorted.slice(0, 15).map(d => ({
      instrument: d.instrument,
      timeframe: d.timeframe && d.timeframe !== 'Unknown' ? d.timeframe : '',
      verdict: d.verdict as 'BUY' | 'SELL',
      outcome: d.outcome as 'tp1' | 'sl',
      date: d.createdAt.slice(0, 10),
      r: rewardR(d),
      auto: d.source === 'autopilot',
    })),
    bySource: {
      screenshots: sourceStats(docs.filter(d => d.source !== 'autopilot')),
      autopilot: sourceStats(docs.filter(d => d.source === 'autopilot')),
    },
    correction: (() => {
      const re = docs.filter(d => d.recheckedAt)
      return re.length ? { rechecked: re.length, changed: re.filter(d => d.previousOutcome).length } : null
    })(),
    updatedAt: new Date(now).toISOString(),
  }
}

// Scores any open plans, saves new outcomes, and returns the summary.
async function compute(): Promise<Computed> {
  const db = adminDb()
  const snap = await db.collection(COLLECTION).orderBy('createdAt', 'desc').limit(MAX_LOAD).get()
  const docs = snap.docs.map(d => ({ id: d.id, ...(d.data() as SignalDoc) }))

  const maxAge = MAX_TRADE_AGE_DAYS * 86400_000
  const open = docs.filter(d => d.outcome === 'open' && d.verdict !== 'NEUTRAL')
  const updates = new Map<string, Outcome>()

  const live = open.filter(d => Date.now() - Date.parse(d.createdAt) <= maxAge)
  for (const d of open) if (!live.includes(d)) updates.set(d.id, 'expired')
  // Metal plans settled against futures prices, re-checked once with spot.
  const recheck = oandaConfigured()
    ? docs.filter(d => isMetal(d.instrument) && (d.outcome === 'tp1' || d.outcome === 'sl') && !d.priceSource)
    : []
  const toScore = [...live, ...recheck]
  const rechecked = new Map<string, Outcome>()
  if (toScore.length) {
    const results = await scoreTrades(toScore.map(d => ({
      id: d.id, instrument: d.instrument, verdict: d.verdict as 'BUY' | 'SELL',
      takeProfit1: d.takeProfit1, stopLoss: d.stopLoss, createdAt: d.createdAt,
    })), { spot: oandaSpot })
    for (const r of results) {
      if (recheck.some(d => d.id === r.id)) rechecked.set(r.id, r.outcome ?? 'open')
      else if (r.outcome) updates.set(r.id, r.outcome)
    }
  }

  if (updates.size || rechecked.size) {
    const scoredAt = new Date().toISOString()
    const writer = db.bulkWriter()
    for (const [id, outcome] of Array.from(updates.entries())) {
      const metal = spotOnly(docs.find(d => d.id === id)?.instrument ?? '')
      writer.update(db.collection(COLLECTION).doc(id), { outcome, scoredAt, ...(metal ? { priceSource: 'oanda-spot' } : {}) })
    }
    // A correction keeps its original scoredAt, so it doesn't arrive as a
    // new result (no result-video alert for it).
    for (const [id, outcome] of Array.from(rechecked.entries())) {
      const d = docs.find(x => x.id === id)!
      const changed = outcome !== d.outcome
      writer.update(db.collection(COLLECTION).doc(id), {
        outcome, priceSource: 'oanda-spot', recheckedAt: scoredAt, ...(changed ? { previousOutcome: d.outcome } : {}),
      })
      if (changed) d.previousOutcome = d.outcome
      d.outcome = outcome; d.priceSource = 'oanda-spot'; d.recheckedAt = scoredAt
    }
    await writer.close()
    for (const d of docs) {
      const o = updates.get(d.id)
      if (o) d.outcome = o
    }
  }
  return { results: summarize(docs), lessons: buildLessons(docs) }
}

interface Computed { results: PublicResults; lessons: Lessons }

let cache: { at: number; value: Computed } | null = null
let inflight: Promise<Computed> | null = null

async function getComputed(): Promise<Computed> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  inflight ??= compute()
    .then(value => { cache = { at: Date.now(), value }; return value })
    .finally(() => { inflight = null })
  return inflight
}

export async function getPublicResults(): Promise<PublicResults> {
  return (await getComputed()).results
}

// What the AI has learned from every scored plan so far (see lessons.ts).
// Never throws, and never holds up an analysis for long: if the record needs
// rescoring and that takes more than a few seconds, the last known lessons
// (or none) are used and the rescoring finishes in the background.
const LESSONS_WAIT_MS = 4000

export async function getLessons(): Promise<Lessons | null> {
  const stale = cache?.value.lessons ?? null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), LESSONS_WAIT_MS) })
    const fresh = await Promise.race([getComputed().then(c => c.lessons), timeout])
    return fresh ?? stale
  } catch (err) {
    console.error('Loading lessons failed:', (err as Error).message)
    return stale
  } finally {
    clearTimeout(timer)
  }
}
