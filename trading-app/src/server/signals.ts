import { adminDb } from './admin'
import { scoreTrades, MAX_TRADE_AGE_DAYS } from '@/lib/scoring'
import type { ScreenshotAnalysis } from '@/lib/types'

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

interface SignalDoc {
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
}

export async function recordSignal(plan: ScreenshotAnalysis): Promise<void> {
  if (!plan.isChart) return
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
  }
  await adminDb().collection(COLLECTION).add(doc)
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
  recent: Array<{ instrument: string; verdict: 'BUY' | 'SELL'; outcome: 'tp1' | 'sl'; date: string; r: number | null }>
  updatedAt: string
}

const num = (s: string) => parseFloat(String(s).replace(/[,\s]/g, ''))

// Reward-to-risk of TP1 from the plan's own levels (a win earns this many R).
export function rewardR(s: Pick<SignalDoc, 'entry' | 'takeProfit1' | 'stopLoss'>): number | null {
  const entry = num(s.entry), tp = num(s.takeProfit1), sl = num(s.stopLoss)
  const risk = Math.abs(entry - sl), reward = Math.abs(tp - entry)
  if (![entry, tp, sl].every(Number.isFinite) || risk === 0) return null
  return reward / risk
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
      verdict: d.verdict as 'BUY' | 'SELL',
      outcome: d.outcome as 'tp1' | 'sl',
      date: d.createdAt.slice(0, 10),
      r: rewardR(d),
    })),
    updatedAt: new Date(now).toISOString(),
  }
}

// Scores any open plans, saves new outcomes, and returns the summary.
async function compute(): Promise<PublicResults> {
  const db = adminDb()
  const snap = await db.collection(COLLECTION).orderBy('createdAt', 'desc').limit(MAX_LOAD).get()
  const docs = snap.docs.map(d => ({ id: d.id, ...(d.data() as SignalDoc) }))

  const maxAge = MAX_TRADE_AGE_DAYS * 86400_000
  const open = docs.filter(d => d.outcome === 'open' && d.verdict !== 'NEUTRAL')
  const updates = new Map<string, Outcome>()

  const live = open.filter(d => Date.now() - Date.parse(d.createdAt) <= maxAge)
  for (const d of open) if (!live.includes(d)) updates.set(d.id, 'expired')
  if (live.length) {
    const results = await scoreTrades(live.map(d => ({
      id: d.id, instrument: d.instrument, verdict: d.verdict as 'BUY' | 'SELL',
      takeProfit1: d.takeProfit1, stopLoss: d.stopLoss, createdAt: d.createdAt,
    })))
    for (const r of results) if (r.outcome) updates.set(r.id, r.outcome)
  }

  if (updates.size) {
    const scoredAt = new Date().toISOString()
    const writer = db.bulkWriter()
    for (const [id, outcome] of Array.from(updates.entries())) {
      writer.update(db.collection(COLLECTION).doc(id), { outcome, scoredAt })
    }
    await writer.close()
    for (const d of docs) {
      const o = updates.get(d.id)
      if (o) d.outcome = o
    }
  }
  return summarize(docs)
}

let cache: { at: number; value: PublicResults } | null = null
let inflight: Promise<PublicResults> | null = null

export async function getPublicResults(): Promise<PublicResults> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  inflight ??= compute()
    .then(value => { cache = { at: Date.now(), value }; return value })
    .finally(() => { inflight = null })
  return inflight
}
