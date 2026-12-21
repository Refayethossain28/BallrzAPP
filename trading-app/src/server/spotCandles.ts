import { getCandlesSince, oandaConfigured } from './oanda'
import { toOandaInstrument } from './ownerTrading'
import type { Candle, SpotCandles } from '@/lib/scoring'

// Spot hourly candles from OANDA (the same feed the autopilot charts come
// from), for scoring gold and silver plans. Read-only price data; null when
// OANDA isn't connected, so those plans stay open rather than being scored
// against the wrong price.
export const oandaSpot: SpotCandles = async (instrument, fromMs) => {
  if (!oandaConfigured()) return null
  const inst = toOandaInstrument(instrument)
  if (!inst) return null
  // From the start of that hour (scoreTrade itself skips the candle the plan
  // was made in, as with Yahoo's).
  const from = Math.floor(fromMs / 3_600_000) * 3_600_000
  const candles = await getCandlesSince(inst, 'H1', from)
  return candles.map((k): Candle => ({ t: k.t, high: k.h, low: k.l }))
}
