// OANDA v20 REST client for the owner's own trading account. Server-only:
// the API token never reaches the browser.
//
// DEMO ONLY. The host below is OANDA's practice (fxTrade Practice) server and
// is not configurable, so a live account can't be traded by changing a
// setting. Going live must be a deliberate code change, reviewed on its own.
const HOST = 'https://api-fxpractice.oanda.com'
export const OANDA_ENVIRONMENT = 'practice' as const

export class OandaError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'OandaError'
  }
}

export function oandaConfigured(): boolean {
  return Boolean(process.env.OANDA_API_TOKEN && process.env.OANDA_ACCOUNT_ID)
}

type FetchLike = typeof fetch
let fetchImpl: FetchLike = (...a) => fetch(...a)
// For tests: swap the network layer.
export function setOandaFetch(f: FetchLike) { fetchImpl = f }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = process.env.OANDA_API_TOKEN
  const account = process.env.OANDA_ACCOUNT_ID
  if (!token || !account) throw new OandaError('OANDA is not connected.', 503)
  const res = await fetchImpl(`${HOST}/v3/accounts/${encodeURIComponent(account)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Accept-Datetime-Format': 'RFC3339',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  const data = await res.json().catch(() => ({})) as T & { errorMessage?: string }
  if (!res.ok) {
    const msg = data.errorMessage || `OANDA request failed (${res.status})`
    throw new OandaError(res.status === 401 ? 'OANDA rejected the API token.' : msg, res.status)
  }
  return data
}

export interface AccountSummary {
  balance: number
  nav: number
  currency: string
  openTradeCount: number
  unrealizedPL: number
  marginAvailable: number
  pl: number             // realised profit or loss over the account's life
}

export async function getAccount(): Promise<AccountSummary> {
  const { account: a } = await call<{ account: Record<string, string | number> }>('GET', '/summary')
  return {
    balance: Number(a.balance),
    nav: Number(a.NAV),
    currency: String(a.currency),
    openTradeCount: Number(a.openTradeCount),
    unrealizedPL: Number(a.unrealizedPL),
    marginAvailable: Number(a.marginAvailable),
    pl: Number(a.pl ?? 0),
  }
}

export interface InstrumentInfo {
  name: string
  displayPrecision: number
  tradeUnitsPrecision: number
  minimumTradeSize: number
}

export async function getInstrument(name: string): Promise<InstrumentInfo | null> {
  try {
    const { instruments } = await call<{ instruments: Array<Record<string, string | number>> }>(
      'GET', `/instruments?instruments=${encodeURIComponent(name)}`)
    const i = instruments?.[0]
    if (!i) return null
    return {
      name: String(i.name),
      displayPrecision: Number(i.displayPrecision),
      tradeUnitsPrecision: Number(i.tradeUnitsPrecision),
      minimumTradeSize: Number(i.minimumTradeSize),
    }
  } catch (err) {
    // An unknown instrument is a 400 from OANDA; treat as "not tradeable here".
    if (err instanceof OandaError && err.status === 400) return null
    throw err
  }
}

export interface Quote {
  bid: number
  ask: number
  tradeable: boolean
  // Multiply a loss in the quote currency by this to get the account currency.
  lossToAccount: number | null
}

export async function getQuote(instrument: string, accountCurrency: string): Promise<Quote> {
  const data = await call<{
    prices: Array<{ tradeable?: boolean; bids?: Array<{ price: string }>; asks?: Array<{ price: string }>; closeoutBid?: string; closeoutAsk?: string }>
    homeConversions?: Array<{ currency: string; accountLoss: string }>
  }>('GET', `/pricing?instruments=${encodeURIComponent(instrument)}&includeHomeConversions=true`)
  const p = data.prices?.[0]
  if (!p) throw new OandaError('No price from OANDA for this instrument.', 502)
  const quoteCcy = instrument.split('_')[1]
  const conv = quoteCcy === accountCurrency
    ? 1
    : Number(data.homeConversions?.find(c => c.currency === quoteCcy)?.accountLoss ?? NaN)
  return {
    bid: Number(p.bids?.[0]?.price ?? p.closeoutBid),
    ask: Number(p.asks?.[0]?.price ?? p.closeoutAsk),
    tradeable: p.tradeable !== false,
    lossToAccount: Number.isFinite(conv) && conv > 0 ? conv : null,
  }
}

export interface OpenTrade {
  id: string
  instrument: string
  units: number
  price: number
  openTime: string
  unrealizedPL: number
  stopLoss: number | null
  takeProfit: number | null
}

export async function getOpenTrades(): Promise<OpenTrade[]> {
  const { trades } = await call<{ trades: Array<Record<string, unknown>> }>('GET', '/openTrades')
  return (trades ?? []).map(t => ({
    id: String(t.id),
    instrument: String(t.instrument),
    units: Number(t.currentUnits),
    price: Number(t.price),
    openTime: String(t.openTime),
    unrealizedPL: Number(t.unrealizedPL),
    stopLoss: (t.stopLossOrder as { price?: string } | undefined)?.price ? Number((t.stopLossOrder as { price: string }).price) : null,
    takeProfit: (t.takeProfitOrder as { price?: string } | undefined)?.price ? Number((t.takeProfitOrder as { price: string }).price) : null,
  }))
}

export interface MarketOrder {
  instrument: string
  units: number          // negative = sell
  stopLoss: string       // already at the instrument's display precision
  takeProfit: string
  comment: string
}

export type OrderResult =
  | { filled: true; tradeId: string; price: number; units: number }
  | { filled: false; reason: string }

export async function placeMarketOrder(o: MarketOrder): Promise<OrderResult> {
  const data = await call<{
    orderFillTransaction?: { price?: string; tradeOpened?: { tradeID: string; units: string; price?: string } }
    orderCancelTransaction?: { reason?: string }
  }>('POST', '/orders', {
    order: {
      type: 'MARKET',
      instrument: o.instrument,
      units: String(o.units),
      timeInForce: 'FOK',
      positionFill: 'DEFAULT',
      stopLossOnFill: { price: o.stopLoss, timeInForce: 'GTC' },
      takeProfitOnFill: { price: o.takeProfit, timeInForce: 'GTC' },
      clientExtensions: { tag: 'apexfx', comment: o.comment.slice(0, 120) },
    },
  })
  const opened = data.orderFillTransaction?.tradeOpened
  if (opened) {
    return {
      filled: true,
      tradeId: opened.tradeID,
      price: Number(opened.price ?? data.orderFillTransaction?.price),
      units: Number(opened.units),
    }
  }
  return { filled: false, reason: data.orderCancelTransaction?.reason ?? 'The order was not filled.' }
}

export async function closeTrade(tradeId: string): Promise<void> {
  await call('PUT', `/trades/${encodeURIComponent(tradeId)}/close`, {})
}

export interface TradeDetail {
  id: string
  state: 'OPEN' | 'CLOSED' | 'CLOSE_WHEN_TRADEABLE'
  instrument: string
  units: number           // initial units, negative = sell
  price: number           // fill price
  openTime: string
  closeTime: string | null
  closePrice: number | null
  realizedPL: number
}

// One trade by id, open or closed (null if OANDA doesn't know it).
export async function getTrade(tradeId: string): Promise<TradeDetail | null> {
  try {
    const { trade: t } = await call<{ trade: Record<string, unknown> }>('GET', `/trades/${encodeURIComponent(tradeId)}`)
    return {
      id: String(t.id),
      state: t.state as TradeDetail['state'],
      instrument: String(t.instrument),
      units: Number(t.initialUnits),
      price: Number(t.price),
      openTime: String(t.openTime),
      closeTime: t.closeTime ? String(t.closeTime) : null,
      closePrice: t.averageClosePrice ? Number(t.averageClosePrice) : null,
      realizedPL: Number(t.realizedPL ?? 0),
    }
  } catch (err) {
    if (err instanceof OandaError && err.status === 404) return null
    throw err
  }
}

export interface OandaCandle { t: number; o: number; h: number; l: number; c: number; complete: boolean }
export type Granularity = 'M15' | 'H1' | 'H4' | 'D'

// Mid-price candles from `fromMs` onwards (up to 5,000: about 200 days of
// hourly candles), oldest first.
export async function getCandlesSince(instrument: string, granularity: Granularity, fromMs: number): Promise<OandaCandle[]> {
  const qs = new URLSearchParams({ granularity, price: 'M', from: new Date(fromMs).toISOString(), count: '5000' })
  const data = await call<{ candles?: Array<{ time: string; complete: boolean; mid?: { o: string; h: string; l: string; c: string } }> }>(
    'GET', `/instruments/${encodeURIComponent(instrument)}/candles?${qs}`)
  return (data.candles ?? [])
    .filter(k => k.mid)
    .map(k => ({
      t: Date.parse(k.time), complete: k.complete,
      o: Number(k.mid!.o), h: Number(k.mid!.h), l: Number(k.mid!.l), c: Number(k.mid!.c),
    }))
}

// Recent mid-price candles for an instrument, oldest first.
export async function getCandles(instrument: string, granularity: Granularity, count = 120): Promise<OandaCandle[]> {
  const qs = new URLSearchParams({ granularity, count: String(count), price: 'M' })
  const data = await call<{ candles?: Array<{ time: string; complete: boolean; mid?: { o: string; h: string; l: string; c: string } }> }>(
    'GET', `/instruments/${encodeURIComponent(instrument)}/candles?${qs}`)
  return (data.candles ?? [])
    .filter(k => k.mid)
    .map(k => ({
      t: Date.parse(k.time), complete: k.complete,
      o: Number(k.mid!.o), h: Number(k.mid!.h), l: Number(k.mid!.l), c: Number(k.mid!.c),
    }))
}
