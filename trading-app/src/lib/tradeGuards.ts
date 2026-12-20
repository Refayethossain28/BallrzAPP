// Pure checks that keep the owner's demo trading out of trouble. No I/O.

// ── Wide-spread window ────────────────────────────────────────────────────
// Every day at 5pm New York the trading day rolls over: banks step back and
// spreads widen several times over for a while, most of all at the Sunday
// reopen. A trade opened then starts hundreds of pounds down. 16:45–18:00
// New York is 21:45–23:00 UK for most of the year (it shifts by an hour for
// the few weeks when US and UK daylight saving differ).
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })

export function inSpreadWindow(now: number): boolean {
  const parts = NY.formatToParts(new Date(now))
  const h = Number(parts.find(p => p.type === 'hour')?.value)
  const m = Number(parts.find(p => p.type === 'minute')?.value)
  const mins = h * 60 + m
  return mins >= 16 * 60 + 45 && mins < 18 * 60
}

// ── Currency exposure ─────────────────────────────────────────────────────
// SELL EUR/USD, SELL GBP/USD and SELL AUD/USD are three ways of making one
// bet: the dollar goes up. Each currency may carry at most this many open
// trades leaning the same way.
export const MAX_SAME_WAY = 2

// +1 for each currency the trade is long, -1 for each it is short.
// "EUR_USD" with +units: long EUR, short USD.
// A stock index (US30_USD) is a bet on the index alone, not against the
// currency it's priced in.
const CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD', 'XAU', 'XAG'])
function legs(instrument: string, units: number): Array<[string, 1 | -1]> {
  const [base, quote] = instrument.split('_')
  if (!base || !quote || !units) return []
  const d: 1 | -1 = units > 0 ? 1 : -1
  if (!CURRENCIES.has(base)) return [[base, d]]
  return [[base, d], [quote, d === 1 ? -1 : 1]]
}

const words: Record<string, string> = {
  USD: 'the US dollar', EUR: 'the euro', GBP: 'the pound', JPY: 'the yen', CHF: 'the Swiss franc',
  AUD: 'the Australian dollar', NZD: 'the New Zealand dollar', CAD: 'the Canadian dollar', XAU: 'gold',
  US30: 'the USA 30', JP225: 'the Japan 225', UK100: 'the UK 100',
}

// Says why a new trade would pile onto a bet that's already open, or null.
export function exposureBlock(open: Array<{ instrument: string; units: number }>, instrument: string, units: number,
  max = MAX_SAME_WAY): string | null {
  for (const [cur, dir] of legs(instrument, units)) {
    const same = open.filter(t => legs(t.instrument, t.units).some(([c, d]) => c === cur && d === dir)).length
    if (same >= max) {
      const name = words[cur] ?? cur
      return `${same} open trades already bet on ${name} going ${dir === 1 ? 'up' : 'down'} (the limit is ${max}).`
    }
  }
  return null
}
