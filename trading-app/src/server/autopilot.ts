import { randomBytes } from 'node:crypto'
import { FieldValue } from 'firebase-admin/firestore'
import { adminDb } from './admin'
import { getCandles, oandaConfigured, type Granularity, type OandaCandle } from './oanda'
import { chartPng } from './chartImage'
import { getLessons, recordSignal } from './signals'
import { placePlan } from './ownerTrading'
import { analyzeScreenshot } from '@/lib/visionModel'
import { lessonsBrief } from '@/lib/lessons'
import { OUT_OF_CREDITS_MESSAGE } from '@/lib/anthropicErrors'
import { inSpreadWindow } from '@/lib/tradeGuards'

// Autopilot: builds the track record faster by having the AI analyse charts
// on its own, owner-switched, on a fixed list of pairs and timeframes.
//
// Every few minutes the scheduled function (functions-side/apexfx.js) calls
// /api/autopilot/tick. Each (pair, timeframe) is analysed at most once per
// candle of its timeframe, and not at all while its last BUY/SELL plan is
// still open, so calls don't stack up on one market. The chart is drawn from
// OANDA prices (src/server/chartImage.ts) and goes through the SAME analysis
// as a user's screenshot. Every result is recorded in the public record,
// marked source: 'autopilot' and shown apart on /results. BUY/SELL calls can
// also be placed on the owner's OANDA DEMO account, through the same checks
// and limits as a one-tap trade (ownerTrading.placePlan).
//
// Each analysis is a paid AI call: the owner sets a daily cap, and the
// autopilot switches itself off if the AI account runs out of credits (so
// customers' analyses aren't starved by it for longer than one batch).

// The owner's watchlist (21 Dec 2026): 8 currency pairs and 3 stock indices.
export const AUTOPILOT_PAIRS = [
  'EUR_USD', 'GBP_USD', 'USD_JPY', 'USD_CHF', 'EUR_GBP', 'USD_CAD',
  'GBP_CHF', 'US30_USD', 'JP225_USD', 'UK100_GBP', 'GBP_JPY',
] as const

export const AUTOPILOT_TIMEFRAMES: ReadonlyArray<{ g: Granularity; label: string; ms: number }> = [
  { g: 'H1', label: '1h', ms: 60 * 60_000 },
  { g: 'H4', label: '4h', ms: 4 * 60 * 60_000 },
  // OANDA's daily candle opens at 5pm New York; scanning from midnight UTC
  // reads the day just closed, after the rollover spreads have settled.
  { g: 'D', label: 'Daily', ms: 24 * 60 * 60_000 },
]

// Rough cost of one analysis (chart image + reasoning + web search), for the
// spend estimate shown to the owner. Not used to limit anything.
export const EST_COST_GBP = 0.2

const BATCH = 6            // analyses per tick, run side by side
const BUDGET_MS = 44_000   // per analysis, so a batch answers inside App Hosting's ~60 s
const PLACE_UNTIL_MS = 52_000 // demo orders left after this wait for the next tick
const LOCK_MS = 90_000     // one tick at a time

export interface AutopilotSettings {
  enabled: boolean
  maxScansPerDay: number
  placeOnDemo: boolean
}

export const AUTOPILOT_DEFAULTS: AutopilotSettings = { enabled: false, maxScansPerDay: 1000, placeOnDemo: true }
export const MAX_SCANS_LIMIT = 5000

const cfgRef = () => adminDb().collection('apexfx_trading').doc('autopilot')
const dayRef = (day: string) => adminDb().collection('apexfx_trading').doc(`autopilot-day-${day}`)
const slotRef = (id: string) => adminDb().collection('apexfx_autopilot').doc(id)
const today = () => new Date().toISOString().slice(0, 10)

// How each market is named in plans and on screen ("USA 30", not "US30/USD").
const INDEX_LABELS: Record<string, string> = { US30_USD: 'USA 30', JP225_USD: 'Japan 225', UK100_GBP: 'UK 100' }
export const pairLabel = (p: string) => INDEX_LABELS[p] ?? p.replace('_', '/')
export const slotId = (pair: string, g: Granularity) => `${pair}-${g}`

export function sanitizeAutopilot(input: Partial<AutopilotSettings>, base = AUTOPILOT_DEFAULTS): AutopilotSettings {
  const n = Number(input.maxScansPerDay)
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : base.enabled,
    placeOnDemo: typeof input.placeOnDemo === 'boolean' ? input.placeOnDemo : base.placeOnDemo,
    maxScansPerDay: Number.isFinite(n) ? Math.round(Math.min(MAX_SCANS_LIMIT, Math.max(0, n))) : base.maxScansPerDay,
  }
}

interface CfgDoc extends Partial<AutopilotSettings> { tickKey?: string; lockUntil?: number; stoppedReason?: string | null }

async function readCfg(): Promise<{ settings: AutopilotSettings; doc: CfgDoc }> {
  const doc = ((await cfgRef().get()).data() ?? {}) as CfgDoc
  return { settings: sanitizeAutopilot(doc), doc }
}

export async function saveAutopilot(input: Partial<AutopilotSettings>): Promise<AutopilotSettings> {
  const { settings, doc } = await readCfg()
  const next = sanitizeAutopilot(input, settings)
  await cfgRef().set({
    ...next,
    // The key the scheduled function sends with each tick; made once.
    tickKey: doc.tickKey ?? randomBytes(24).toString('hex'),
    ...(next.enabled ? { stoppedReason: null } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true })
  return next
}

// ── Scheduling (pure, tested) ─────────────────────────────────────────────

export interface SlotState { lastScanAt?: number; openPlanId?: string | null; pendingPlaceId?: string | null }

// Which (pair, timeframe) slots should be analysed now, oldest first. A slot
// is due once a new candle of its timeframe has started since its last scan,
// unless a BUY/SELL plan on that market (any timeframe) is still open.
export function dueSlots(now: number, slots: Record<string, SlotState>, openPlans: Set<string>) {
  const due: Array<{ pair: string; tf: typeof AUTOPILOT_TIMEFRAMES[number]; last: number }> = []
  for (const pair of AUTOPILOT_PAIRS) {
    // One call per market at a time: while any timeframe's last plan on this
    // market is still open, its other timeframes wait too, so one move isn't
    // recorded (and traded) twice.
    const busy = AUTOPILOT_TIMEFRAMES.some(tf => {
      const id = slots[slotId(pair, tf.g)]?.openPlanId
      return !!id && openPlans.has(id)
    })
    if (busy) continue
    for (const tf of AUTOPILOT_TIMEFRAMES) {
      const s = slots[slotId(pair, tf.g)] ?? {}
      const last = s.lastScanAt ?? 0
      if (Math.floor(now / tf.ms) > Math.floor(last / tf.ms)) due.push({ pair, tf, last })
    }
  }
  return due.sort((a, b) => a.last - b.last || b.tf.ms - a.tf.ms)
}

// At most one timeframe per market in a batch (the first in priority order):
// two timeframes analysed side by side could both call the same move.
export function onePerPair<T extends { pair: string }>(due: T[]): T[] {
  const seen = new Set<string>()
  return due.filter(d => !seen.has(d.pair) && !!seen.add(d.pair))
}

// Forex is shut from Friday evening to Sunday evening (UTC, give or take an
// hour with daylight saving). Weekend ticks stop here; the candles' own age
// catches the edges.
export function marketClosedNow(now: number): boolean {
  const d = new Date(now)
  const day = d.getUTCDay(), h = d.getUTCHours()
  return day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 21)
}

export function candlesFresh(candles: OandaCandle[], tfMs: number, now: number): boolean {
  const last = candles[candles.length - 1]
  return !!last && now - last.t < 2 * tfMs + 5 * 60_000
}

// Counts the day's notable skips for the diary's "what happened today" line.
async function countSkip(blocked: string | undefined) {
  if (!blocked) return
  const same = blocked.match(/already bet on (.+?) \(the limit/)
  const update = same ? { sameBet: FieldValue.increment(1), sameBetWhat: same[1] }
    : /confidence \(\d+\) is below/.test(blocked) ? { lowConfidence: FieldValue.increment(1) }
    : null
  if (update) await dayRef(today()).set(update, { merge: true }).catch(() => {})
}

// ── Tick ──────────────────────────────────────────────────────────────────

export type TickResult =
  | { ran: false; reason: string }
  | { ran: true; scanned: number; results: Array<{ slot: string; note: string }> }

export async function autopilotTick(key: string | null): Promise<TickResult | 'forbidden'> {
  const { settings, doc } = await readCfg()
  if (!doc.tickKey || key !== doc.tickKey) return 'forbidden'
  if (!settings.enabled) return { ran: false, reason: 'off' }
  if (!oandaConfigured()) return { ran: false, reason: 'OANDA not connected' }
  const now = Date.now()
  if (marketClosedNow(now)) return { ran: false, reason: 'market closed' }
  // Spreads are wide around the nightly rollover and the Sunday reopen: no
  // analyses (or trades) until they settle. Calls already waiting to be
  // placed wait too, and lapse if they get too old.
  if (inSpreadWindow(now)) return { ran: false, reason: 'wide spreads (rollover)' }

  // One tick at a time.
  const db = adminDb()
  const locked = await db.runTransaction(async tx => {
    const snap = await tx.get(cfgRef())
    if (Number(snap.data()?.lockUntil ?? 0) > now) return false
    tx.update(cfgRef(), { lockUntil: now + LOCK_MS })
    return true
  })
  if (!locked) return { ran: false, reason: 'busy' }
  const started = Date.now()

  // Places one plan on the demo account and notes how it went.
  const place = async (id: string, planId: string, prefix: string) => {
    let note = prefix
    try {
      const p = await placePlan(planId)
      note += p.placed ? ` · placed ${p.placed.units} units` : ` · not placed: ${p.blocked ?? 'unknown'}`
      if (p.placed) await dayRef(today()).set({ placed: FieldValue.increment(1) }, { merge: true })
      await countSkip(p.blocked)
    } catch (err) {
      note += ` · not placed: ${(err as Error).message}`
    }
    await slotRef(id).set({ lastNote: note, pendingPlaceId: null }, { merge: true })
    return note
  }

  try {
    const used = Number((await dayRef(today()).get()).data()?.scans ?? 0)
    const remaining = settings.maxScansPerDay - used
    if (remaining <= 0) return { ran: false, reason: 'daily cap reached' }

    const slotSnap = await db.collection('apexfx_autopilot').get()
    const slots: Record<string, SlotState> = {}
    slotSnap.forEach(d => { slots[d.id] = d.data() as SlotState })

    // Calls from the last tick that didn't get placed in time go first.
    const results: Array<{ slot: string; note: string }> = []
    for (const [id, st] of Object.entries(slots)) {
      if (!st.pendingPlaceId) continue
      if (settings.placeOnDemo) {
        const prev = ((slotSnap.docs.find(d => d.id === id)?.data() ?? {}) as { lastNote?: string }).lastNote ?? ''
        results.push({ slot: id, note: await place(id, st.pendingPlaceId, prev) })
      } else {
        await slotRef(id).set({ pendingPlaceId: null }, { merge: true })
      }
    }

    const openIds = Object.values(slots).map(s => s.openPlanId).filter((x): x is string => !!x)
    const openPlans = new Set<string>()
    if (openIds.length) {
      const plans = await db.getAll(...openIds.map(id => db.collection('apexfx_signals').doc(id)))
      for (const p of plans) if (p.exists && p.data()?.outcome === 'open') openPlans.add(p.id)
    }
    const pick = onePerPair(dueSlots(now, slots, openPlans)).slice(0, Math.min(BATCH, remaining))
    if (!pick.length) return results.length ? { ran: true, scanned: 0, results } : { ran: false, reason: 'nothing due' }

    const lessons = await getLessons()
    const brief = lessonsBrief(lessons)
    const trackRecord = brief && lessons ? { brief, settled: lessons.settled } : null

    // Analyse side by side; place on demo one at a time afterwards, so the
    // open-trade limit is checked against each new trade in turn. Orders that
    // don't fit in this request's time are placed at the start of the next.
    const analysed = await Promise.all(pick.map(async ({ pair, tf }) => {
      const id = slotId(pair, tf.g)
      let attempted = false // only an AI call counts towards the daily cap
      try {
        const candles = await getCandles(pair, tf.g, 120)
        if (!candlesFresh(candles, tf.ms, now)) return { id, counted: false, note: 'market closed' }
        const png = await chartPng(candles, pairLabel(pair), tf.label)
        attempted = true
        const result = await analyzeScreenshot([{ base64: png.toString('base64'), mediaType: 'image/png' }], trackRecord, { budgetMs: BUDGET_MS })
        if ('error' in result) {
          await slotRef(id).set({ lastScanAt: now, lastNote: result.error, lastAt: now }, { merge: true })
          return { id, counted: true, note: result.error, outOfCredits: result.error === OUT_OF_CREDITS_MESSAGE }
        }
        // The chart is ours: name the market exactly, whatever the model read.
        const plan = { ...result, instrument: pairLabel(pair), timeframe: tf.label }
        const planId = await recordSignal(plan, { source: 'autopilot' })
        const trade = plan.isChart && (plan.verdict === 'BUY' || plan.verdict === 'SELL') ? planId : null
        await slotRef(id).set({
          lastScanAt: now, lastAt: now, lastVerdict: plan.verdict, lastConfidence: plan.confidence,
          openPlanId: trade, lastNote: `${plan.verdict} ${plan.confidence}`,
          pendingPlaceId: trade && settings.placeOnDemo ? trade : null,
        }, { merge: true })
        return { id, counted: true, note: `${plan.verdict} ${plan.confidence}`, planId: trade }
      } catch (err) {
        // A failure before the AI was asked (an OANDA hiccup fetching
        // candles) leaves the chart due, so the next tick tries it again
        // instead of waiting for the next candle.
        const retry = attempted ? { lastScanAt: now } : {}
        await slotRef(id).set({ ...retry, lastNote: `error: ${(err as Error).message}${attempted ? '' : ' · retrying'}`, lastAt: now }, { merge: true }).catch(() => {})
        return { id, counted: attempted, note: `error: ${(err as Error).message}` }
      }
    }))

    const counted = analysed.filter(a => a.counted).length
    const calls = analysed.filter(a => 'planId' in a && a.planId).length
    if (counted) await dayRef(today()).set({ scans: FieldValue.increment(counted), calls: FieldValue.increment(calls) }, { merge: true })

    for (const a of analysed) {
      let note = a.note
      if ('planId' in a && a.planId && settings.placeOnDemo) {
        note = Date.now() - started < PLACE_UNTIL_MS
          ? await place(a.id, a.planId, a.note)
          : `${a.note} · placing next tick`
      }
      results.push({ slot: a.id, note })
    }

    if (analysed.some(a => 'outOfCredits' in a && a.outOfCredits)) {
      await cfgRef().set({ enabled: false, stoppedReason: 'The AI account ran out of credits. Top it up, then switch the autopilot back on.' }, { merge: true })
    }
    return { ran: true, scanned: counted, results }
  } finally {
    await cfgRef().update({ lockUntil: 0 }).catch(() => {})
  }
}

// ── Owner status ──────────────────────────────────────────────────────────

export async function autopilotStatus() {
  const { settings, doc } = await readCfg()
  const day = (await dayRef(today()).get()).data() ?? {}
  const scansToday = Number(day.scans ?? 0)
  const tradesToday = Number(day.placed ?? 0)
  const slotSnap = await adminDb().collection('apexfx_autopilot').get()
  const slots = slotSnap.docs.map(d => {
    const s = d.data() as { lastAt?: number; lastNote?: string; lastVerdict?: string }
    return { id: d.id, lastAt: s.lastAt ?? null, note: s.lastNote ?? '', verdict: s.lastVerdict ?? null }
  }).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
  return {
    settings,
    stoppedReason: doc.stoppedReason ?? null,
    scansToday,
    tradesToday,
    estCostPerScanGBP: EST_COST_GBP,
    marketClosed: marketClosedNow(Date.now()),
    spreadWindow: inSpreadWindow(Date.now()),
    pairs: AUTOPILOT_PAIRS.map(pairLabel),
    timeframes: AUTOPILOT_TIMEFRAMES.map(t => t.label),
    recent: slots.slice(0, 12),
  }
}
