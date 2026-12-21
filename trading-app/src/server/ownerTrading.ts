import { NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { adminDb, signedInUser, type SignedInUser } from './admin'
import { isOwner } from './billing'
import type { SignalDoc } from './signals'
import { normPair } from '@/lib/lessons'
import { exposureBlock } from '@/lib/tradeGuards'
import {
  OANDA_ENVIRONMENT, getAccount, getInstrument, getOpenTrades, getQuote, oandaConfigured, placeMarketOrder,
  type AccountSummary, type InstrumentInfo, type Quote,
} from './oanda'

// One-tap trading on the OWNER's own OANDA demo account. Nobody else can see
// or use any of this: every route answers 404 unless the signed-in user is
// the owner (APEXFX_OWNER_EMAILS, verified email).
//
// A plan is only ever placed from a record the server wrote itself
// (apexfx_signals/{planId}), never from levels sent by the browser, and each
// plan can be placed at most once. Every order carries its stop loss and
// take profit, sized so that hitting the stop loses the chosen % of the
// account. All of it is checked again at the moment of placing.

// Server-only collections (no client rule matches them, so the default deny applies).
const settingsRef = () => adminDb().collection('apexfx_trading').doc('settings')
const dayRef = (day: string) => adminDb().collection('apexfx_trading').doc(`day-${day}`)
const orderRef = (planId: string) => adminDb().collection('apexfx_trading_orders').doc(planId)

export interface TradingSettings {
  enabled: boolean        // the off switch: false blocks every new order
  riskPct: number         // % of the account lost if the stop is hit
  maxOpenTrades: number
  dailyLossPct: number    // no new trades once today's loss reaches this
  minConfidence: number   // the AI's confidence must be at least this
}

export const DEFAULT_SETTINGS: TradingSettings = {
  enabled: true, riskPct: 1, maxOpenTrades: 3, dailyLossPct: 3, minConfidence: 60,
}
// Bounds for the settings form; also enforced on save.
export const LIMITS = {
  riskPct: [0.1, 2], maxOpenTrades: [1, 10], dailyLossPct: [0.5, 10], minConfidence: [0, 100],
} as const

// A plan older than this is stale: re-analyse the chart instead.
export const MAX_PLAN_AGE_MS = 30 * 60_000
// If price has moved more than this fraction of the stop distance away from
// the plan's entry, the plan no longer describes the market.
export const MAX_DRIFT_R = 0.3
// Target must still be at least this many times the risk at today's price.
export const MIN_RR_NOW = 1

export function sanitizeSettings(input: Partial<TradingSettings>, base = DEFAULT_SETTINGS): TradingSettings {
  const clampTo = (v: unknown, [lo, hi]: readonly [number, number], d: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
  }
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : base.enabled,
    riskPct: clampTo(input.riskPct, LIMITS.riskPct, base.riskPct),
    maxOpenTrades: Math.round(clampTo(input.maxOpenTrades, LIMITS.maxOpenTrades, base.maxOpenTrades)),
    dailyLossPct: clampTo(input.dailyLossPct, LIMITS.dailyLossPct, base.dailyLossPct),
    minConfidence: Math.round(clampTo(input.minConfidence, LIMITS.minConfidence, base.minConfidence)),
  }
}

export async function getSettings(): Promise<TradingSettings> {
  const snap = await settingsRef().get()
  return sanitizeSettings((snap.data() ?? {}) as Partial<TradingSettings>)
}

export async function saveSettings(input: Partial<TradingSettings>): Promise<TradingSettings> {
  const next = sanitizeSettings(input, await getSettings())
  await settingsRef().set({ ...next, updatedAt: FieldValue.serverTimestamp() })
  return next
}

// ── Owner gate ───────────────────────────────────────────────────────────
export async function requireOwner(request: Request): Promise<SignedInUser | NextResponse> {
  const user = await signedInUser(request)
  if (!user || !isOwner(user)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return user
}

// ── Pure sizing and checks (tested on their own) ────────────────────────
const num = (s: string) => parseFloat(String(s).replace(/[,\s]/g, ''))

// "EUR/USD" → "EUR_USD"; gold under any common name → "XAU_USD".
export function toOandaInstrument(instrument: string): string | null {
  const raw = String(instrument).toUpperCase().replace(/\s/g, '')
  if (/^(GOLD|XAU)(\/?USD)?$/.test(raw)) return 'XAU_USD'
  if (/^(SILVER|XAG)(\/?USD)?$/.test(raw)) return 'XAG_USD'
  if (/^(USA?30|DOW(JONES)?|WALLST(REET)?(30)?)(\/?USD)?$/.test(raw)) return 'US30_USD'
  if (/^(JAPAN225|JP225|NIKKEI(225)?)(\/?USD)?$/.test(raw)) return 'JP225_USD'
  if (/^(UK100|FTSE(100)?)(\/?GBP)?$/.test(raw)) return 'UK100_GBP'
  const p = normPair(raw)
  return /^[A-Z]{3}\/[A-Z]{3}$/.test(p) ? p.replace('/', '_') : null
}

export interface PlanLevels {
  verdict: 'BUY' | 'SELL'
  entry: string
  stopLoss: string
  takeProfit1: string
  confidence: number
}

export interface Sizing {
  side: 'BUY' | 'SELL'
  entryNow: number
  stopLoss: string
  takeProfit: string
  units: number           // signed: negative for SELL
  riskAmount: number      // account currency, if the stop is hit
  rrNow: number
}

export function sizeTrade(
  plan: PlanLevels, quote: Quote, inst: InstrumentInfo, nav: number, riskPct: number,
): Sizing | { blocked: string } {
  const entry = num(plan.entry), sl = num(plan.stopLoss), tp = num(plan.takeProfit1)
  if (![entry, sl, tp].every(Number.isFinite)) return { blocked: 'The plan’s price levels could not be read.' }
  const buy = plan.verdict === 'BUY'
  if (buy ? !(sl < entry && tp > entry) : !(sl > entry && tp < entry)) {
    return { blocked: 'The plan’s stop and target are on the wrong sides of the entry.' }
  }
  if (!quote.tradeable) return { blocked: 'OANDA says this market is closed right now.' }
  const now = buy ? quote.ask : quote.bid
  if (!Number.isFinite(now)) return { blocked: 'No live price from OANDA.' }
  if (buy ? now <= sl : now >= sl) return { blocked: 'Price is already past the stop loss.' }
  if (buy ? now >= tp : now <= tp) return { blocked: 'Price is already past the take profit.' }
  const planRisk = Math.abs(entry - sl)
  if (Math.abs(now - entry) / planRisk > MAX_DRIFT_R) {
    return { blocked: 'Price has moved too far from the plan’s entry. Re-analyse the chart.' }
  }
  const risk = Math.abs(now - sl)
  const rrNow = Math.abs(tp - now) / risk
  if (rrNow < MIN_RR_NOW) return { blocked: `At today’s price the target is only ${rrNow.toFixed(2)}× the risk.` }
  if (quote.lossToAccount === null) return { blocked: 'Couldn’t convert the risk to your account currency.' }

  const riskAmount = nav * (riskPct / 100)
  const scale = 10 ** inst.tradeUnitsPrecision
  const units = Math.floor((riskAmount / (risk * quote.lossToAccount)) * scale) / scale
  if (!(units >= inst.minimumTradeSize)) {
    return { blocked: 'At this risk % the position would be below OANDA’s minimum size.' }
  }
  const p = inst.displayPrecision
  return {
    side: plan.verdict,
    entryNow: now,
    stopLoss: sl.toFixed(p),
    takeProfit: tp.toFixed(p),
    units: buy ? units : -units,
    riskAmount: units * risk * quote.lossToAccount,
    rrNow,
  }
}

// ── Preview and place ────────────────────────────────────────────────────
export interface Preview {
  configured: boolean
  environment: typeof OANDA_ENVIRONMENT
  instrument?: string
  currency?: string
  sizing?: Sizing
  riskPct?: number
  blocked?: string
  placed?: { tradeId: string; price: number; units: number }
}

const today = () => new Date().toISOString().slice(0, 10)

// Today's starting value, recorded the first time trading is checked each
// UTC day, so the daily loss limit has something to compare against.
async function dayStartNav(account: AccountSummary): Promise<number> {
  const ref = dayRef(today())
  const snap = await ref.get()
  if (snap.exists) return Number(snap.data()?.startNav)
  await ref.set({ startNav: account.nav, at: FieldValue.serverTimestamp() })
  return account.nav
}

async function check(planId: string): Promise<Preview & { plan?: SignalDoc }> {
  const base: Preview = { configured: oandaConfigured(), environment: OANDA_ENVIRONMENT }
  if (!base.configured) return base

  const planSnap = await adminDb().collection('apexfx_signals').doc(planId).get()
  const plan = planSnap.data() as SignalDoc | undefined
  if (!plan) return { ...base, blocked: 'Plan not found.' }
  if (plan.verdict !== 'BUY' && plan.verdict !== 'SELL') return { ...base, blocked: 'This plan is “no trade”.' }

  const placedSnap = await orderRef(planId).get()
  const placed = placedSnap.data()
  if (placed?.status === 'filled') return { ...base, placed: placed.result }
  if (placed) return { ...base, blocked: 'This plan has already been sent to OANDA.' }

  if (Date.now() - Date.parse(plan.createdAt) > MAX_PLAN_AGE_MS) {
    return { ...base, blocked: 'This plan is over 30 minutes old. Re-analyse the chart.' }
  }
  const instrument = toOandaInstrument(plan.instrument)
  if (!instrument) return { ...base, blocked: `“${plan.instrument}” isn’t an instrument OANDA can trade.` }

  const settings = await getSettings()
  if (!settings.enabled) return { ...base, instrument, blocked: 'Trading is switched off.' }
  if (plan.confidence < settings.minConfidence) {
    return { ...base, instrument, blocked: `The AI’s confidence (${plan.confidence}) is below your minimum of ${settings.minConfidence}.` }
  }

  const [account, inst] = await Promise.all([getAccount(), getInstrument(instrument)])
  if (!inst) return { ...base, instrument, blocked: `OANDA doesn’t offer ${instrument} on this account.` }
  if (account.openTradeCount >= settings.maxOpenTrades) {
    return { ...base, instrument, blocked: `You already have ${account.openTradeCount} open trades (your limit is ${settings.maxOpenTrades}).` }
  }
  const start = await dayStartNav(account)
  if (account.nav <= start * (1 - settings.dailyLossPct / 100)) {
    return { ...base, instrument, blocked: `Today’s loss has reached your ${settings.dailyLossPct}% daily limit.` }
  }

  const quote = await getQuote(instrument, account.currency)
  const sizing = sizeTrade(plan as PlanLevels, quote, inst, account.nav, settings.riskPct)
  if ('blocked' in sizing) return { ...base, instrument, blocked: sizing.blocked }
  const pile = exposureBlock(await getOpenTrades(), instrument, sizing.units)
  if (pile) return { ...base, instrument, blocked: pile }
  return { ...base, instrument, currency: account.currency, sizing, riskPct: settings.riskPct, plan }
}

export async function previewPlan(planId: string): Promise<Preview> {
  const { plan: _plan, ...preview } = await check(planId)
  return preview
}

export async function placePlan(planId: string): Promise<Preview> {
  const { plan, ...preview } = await check(planId)
  if (!plan || !preview.sizing || !preview.instrument || preview.blocked || preview.placed) return preview

  // Claim the plan first: create() fails if it already exists, so a double
  // tap or a retry can never send two orders for one plan.
  try {
    await orderRef(planId).create({
      status: 'placing', instrument: preview.instrument, sizing: preview.sizing, environment: OANDA_ENVIRONMENT,
      createdAt: FieldValue.serverTimestamp(),
    })
  } catch {
    return { ...preview, sizing: undefined, blocked: 'This plan has already been sent to OANDA.' }
  }

  const s = preview.sizing
  try {
    const result = await placeMarketOrder({
      instrument: preview.instrument, units: s.units, stopLoss: s.stopLoss, takeProfit: s.takeProfit,
      comment: `ApexFX plan ${planId}`,
    })
    if (result.filled) {
      const placed = { tradeId: result.tradeId, price: result.price, units: result.units }
      await orderRef(planId).update({ status: 'filled', result: placed, filledAt: FieldValue.serverTimestamp() })
      return { ...preview, placed }
    }
    await orderRef(planId).update({ status: 'rejected', reason: result.reason })
    return { ...preview, blocked: `OANDA didn’t fill the order: ${result.reason}.` }
  } catch (err) {
    const message = (err as Error).message
    await orderRef(planId).update({ status: 'error', reason: message }).catch(() => {})
    return { ...preview, blocked: `OANDA error: ${message}` }
  }
}

export async function tradingStatus() {
  const settings = await getSettings()
  if (!oandaConfigured()) return { configured: false, environment: OANDA_ENVIRONMENT, settings }
  const [account, trades] = await Promise.all([getAccount(), getOpenTrades()])
  const start = await dayStartNav(account)
  return { configured: true, environment: OANDA_ENVIRONMENT, settings, account, trades, dayStartNav: start }
}
