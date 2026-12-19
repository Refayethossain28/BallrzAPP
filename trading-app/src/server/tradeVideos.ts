import { FieldValue } from 'firebase-admin/firestore'
import { adminDb } from './admin'
import { getAccount, getTrade, oandaConfigured } from './oanda'
import { toYahooSymbol } from '@/lib/scoring'
import { buildVideoItems, type DemoInput, type PlanInput, type VideoItem } from '@/lib/tradeVideo'

// Owner only (the routes check): the finished trades that get a result video,
// and the hourly prices each video's chart is drawn from.

const PLANS_LOADED = 500
const DEMO_ORDERS_LOADED = 60

// Remembered so the scheduled function (functions-side/apexfx.js) knows whose
// devices to tell when a new result is ready.
export async function rememberOwner(uid: string) {
  await adminDb().collection('apexfx_trading').doc('videos').set({ ownerUid: uid, seenAt: FieldValue.serverTimestamp() }, { merge: true })
}

export async function listVideoItems(): Promise<{ items: VideoItem[]; demoError?: string }> {
  const db = adminDb()
  const snap = await db.collection('apexfx_signals').orderBy('createdAt', 'desc').limit(PLANS_LOADED).get()
  const plans: PlanInput[] = snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<PlanInput, 'id'>) }))

  const demos: DemoInput[] = []
  let demoError: string | undefined
  if (oandaConfigured()) {
    try {
      const orders = await db.collection('apexfx_trading_orders').where('status', '==', 'filled').limit(DEMO_ORDERS_LOADED).get()
      if (!orders.empty) {
        const { currency } = await getAccount()
        const found = await Promise.all(orders.docs.map(async o => {
          const data = o.data() as { result?: { tradeId?: string }; sizing?: { riskAmount?: number } }
          const tradeId = data.result?.tradeId
          if (!tradeId) return null
          const t = await getTrade(tradeId)
          if (!t) return null
          return {
            planId: o.id, state: t.state, realizedPL: t.realizedPL, currency,
            fillPrice: t.price, closePrice: t.closePrice, closeTime: t.closeTime,
            riskAmount: data.sizing?.riskAmount ?? null,
          } satisfies DemoInput
        }))
        for (const d of found) if (d) demos.push(d)
      }
    } catch (err) {
      demoError = (err as Error).message
    }
  }
  // A demo trade's plan may be older than the plans loaded: add it.
  const loaded = new Set(plans.map(p => p.id))
  const missing = demos.filter(d => !loaded.has(d.planId))
  for (const d of missing) {
    const p = await db.collection('apexfx_signals').doc(d.planId).get()
    if (p.exists) plans.push({ id: p.id, ...(p.data() as Omit<PlanInput, 'id'>) })
  }
  return { items: buildVideoItems(plans, demos), demoError }
}

export interface OHLC { t: number; o: number; h: number; l: number; c: number }

const HOUR = 3600_000

// Hourly candles from a day and a half before the plan to a few hours after
// it settled, for the video's chart.
export async function videoCandles(planId: string, settledAt: string): Promise<OHLC[]> {
  const snap = await adminDb().collection('apexfx_signals').doc(planId).get()
  const plan = snap.data() as PlanInput | undefined
  if (!plan) return []
  const symbol = toYahooSymbol(plan.instrument)
  if (!symbol) return []
  const from = Date.parse(plan.createdAt) - 36 * HOUR
  const settled = Date.parse(settledAt)
  const to = Math.min(Date.now(), (Number.isFinite(settled) ? settled : Date.now()) + 4 * HOUR)
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?period1=${Math.floor(from / 1000)}&period2=${Math.floor(to / 1000)}&interval=60m`
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (ApexFX result video)' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return []
    const data = await res.json() as {
      chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<Record<'open' | 'high' | 'low' | 'close', (number | null)[]>> } }> }
    }
    const r = data.chart?.result?.[0]
    const q = r?.indicators?.quote?.[0]
    if (!r?.timestamp || !q) return []
    const out: OHLC[] = []
    r.timestamp.forEach((ts, i) => {
      const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i]
      if (o != null && h != null && l != null && c != null) out.push({ t: ts * 1000, o, h, l, c })
    })
    return out.slice(-160)
  } catch {
    return []
  }
}
