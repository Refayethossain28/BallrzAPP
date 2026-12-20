// Result videos: one short vertical clip per finished trade, for the owner to
// post (owner page /trading/videos). This file is the pure part, shared by
// the server (which picks the trades) and the browser (which draws them):
// which trades qualify, the running record, the caption.
//
// Two kinds of result, always labelled apart in the video and the caption:
//   plan — an AI plan from the public record (apexfx_signals), scored against
//          hourly prices. Hypothetical: no money was traded.
//   demo — the same plan placed on the owner's OANDA DEMO account and closed
//          there, with the demo account's real fill and profit or loss.
// Wins and losses both get a video; nothing is filtered by result.

export type VideoSource = 'plan' | 'demo'

export interface VideoRecord {
  weekWins: number
  weekLosses: number
  wins: number
  losses: number
}

export interface VideoItem {
  id: string                  // the plan's id in apexfx_signals
  source: VideoSource
  auto: boolean               // the AI picked this chart itself (autopilot), not a user's screenshot
  instrument: string
  timeframe: string
  verdict: 'BUY' | 'SELL'
  confidence: number
  entry: number
  stopLoss: number
  takeProfit: number
  createdAt: string
  settledAt: string
  outcome: 'win' | 'loss'
  r: number                   // result in risk units: +reward:risk for a win, -1 for a stop
  demo?: { pl: number; currency: string; fillPrice: number; closePrice: number | null }
  record: VideoRecord         // the public record of plans settled up to this one
}

export interface PlanInput {
  id: string
  instrument: string
  timeframe: string
  verdict: string
  confidence: number
  entry: string
  takeProfit1: string
  stopLoss: string
  outcome: string
  createdAt: string
  scoredAt?: string
  source?: string
}

export interface DemoInput {
  planId: string
  state: string
  realizedPL: number
  currency: string
  fillPrice: number
  closePrice: number | null
  closeTime: string | null
  riskAmount: number | null   // what the stop would have lost, from the order's sizing
}

const num = (s: string) => parseFloat(String(s).replace(/[,\s]/g, ''))

export function levelsOf(p: Pick<PlanInput, 'entry' | 'takeProfit1' | 'stopLoss'>) {
  const entry = num(p.entry), takeProfit = num(p.takeProfit1), stopLoss = num(p.stopLoss)
  if (![entry, takeProfit, stopLoss].every(Number.isFinite) || entry === stopLoss) return null
  return { entry, takeProfit, stopLoss, rewardR: Math.abs(takeProfit - entry) / Math.abs(entry - stopLoss) }
}

const WEEK_MS = 7 * 86400_000

// The record as it stood when `at` was settled: every plan settled by then,
// and those settled in the 7 days before it.
export function recordAt(plans: PlanInput[], at: string): VideoRecord {
  const t = Date.parse(at)
  const rec: VideoRecord = { weekWins: 0, weekLosses: 0, wins: 0, losses: 0 }
  for (const p of plans) {
    if (p.outcome !== 'tp1' && p.outcome !== 'sl') continue
    const s = Date.parse(p.scoredAt ?? p.createdAt)
    if (!(s <= t)) continue
    const win = p.outcome === 'tp1'
    if (win) rec.wins++; else rec.losses++
    if (t - s < WEEK_MS) { if (win) rec.weekWins++; else rec.weekLosses++ }
  }
  return rec
}

// Every finished trade, newest first. A plan placed on the demo account and
// closed there becomes a "demo" video (with the real profit or loss), even
// if price never reached its stop or target (closed by hand). Other settled
// plans become "plan" videos.
export function buildVideoItems(plans: PlanInput[], demos: DemoInput[], limit = 40): VideoItem[] {
  const demoByPlan = new Map(demos.filter(d => d.state === 'CLOSED').map(d => [d.planId, d]))
  const items: VideoItem[] = []
  for (const p of plans) {
    if (p.verdict !== 'BUY' && p.verdict !== 'SELL') continue
    const lv = levelsOf(p)
    if (!lv) continue
    const base = {
      id: p.id, auto: p.source === 'autopilot', instrument: p.instrument, timeframe: p.timeframe, verdict: p.verdict as 'BUY' | 'SELL',
      confidence: p.confidence, entry: lv.entry, stopLoss: lv.stopLoss, takeProfit: lv.takeProfit, createdAt: p.createdAt,
    }
    const d = demoByPlan.get(p.id)
    if (d) {
      const settledAt = d.closeTime ?? p.scoredAt ?? p.createdAt
      const win = d.realizedPL > 0
      const r = d.riskAmount && d.riskAmount > 0
        ? d.realizedPL / d.riskAmount
        : p.outcome === 'tp1' ? lv.rewardR : -1
      items.push({
        ...base, source: 'demo', settledAt, outcome: win ? 'win' : 'loss', r,
        demo: { pl: d.realizedPL, currency: d.currency, fillPrice: d.fillPrice, closePrice: d.closePrice },
        record: recordAt(plans, settledAt),
      })
      continue
    }
    if (p.outcome !== 'tp1' && p.outcome !== 'sl') continue
    const settledAt = p.scoredAt ?? p.createdAt
    items.push({
      ...base, source: 'plan', settledAt,
      outcome: p.outcome === 'tp1' ? 'win' : 'loss',
      r: p.outcome === 'tp1' ? lv.rewardR : -1,
      record: recordAt(plans, settledAt),
    })
  }
  return items.sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)).slice(0, limit)
}

export const fmtR = (r: number) => `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}R`

export function fmtMoney(n: number, currency: string) {
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency, signDisplay: 'always' }).format(n)
  } catch {
    return `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)} ${currency}`
  }
}

export function winRate(rec: VideoRecord): number | null {
  const n = rec.wins + rec.losses
  return n ? Math.round((rec.wins / n) * 100) : null
}

const hashtag = (instrument: string) => {
  const raw = instrument.toLowerCase().replace(/[^a-z]/g, '')
  return raw === 'xauusd' || raw === 'gold' ? 'gold #xauusd' : raw
}

// The TikTok caption. Says what kind of result it is, posts the record
// alongside it, and carries the risk line on every post.
export function captionFor(v: VideoItem): string {
  const head = `${v.instrument} ${v.timeframe} ${v.verdict}`
  const result = v.outcome === 'win'
    ? (v.source === 'demo' ? `closed in profit ✅ ${fmtR(v.r)}` : `hit take profit ✅ ${fmtR(v.r)}`)
    : (v.source === 'demo' ? `closed at a loss ❌ ${fmtR(v.r)}` : `stopped out ❌ ${fmtR(v.r)}`)
  const who = v.auto ? 'The AI picked this chart on its own (autopilot). ' : ''
  const what = who + (v.source === 'demo'
    ? `Placed on my OANDA demo account (practice money)${v.demo ? `: ${fmtMoney(v.demo.pl, v.demo.currency)}` : ''}.`
    : 'The AI’s plan, scored against real prices (no money traded).')
  const losses = v.outcome === 'loss' ? ' We post the losses too.' : ''
  const wr = winRate(v.record)
  const rec = `This week: ${v.record.weekWins}W ${v.record.weekLosses}L${wr !== null ? ` · all-time ${wr}% wins` : ''}.`
  return [
    `${head}: ${result}.${losses}`,
    what,
    rec,
    'Every ApexFX plan is scored in public: wins and losses.',
    'Not financial advice. Past results don’t guarantee future results.',
    `#forex #${hashtag(v.instrument)} #trading #forextrader #daytrading #apexfx`,
  ].join('\n')
}
