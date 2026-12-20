import assert from 'node:assert/strict'
// Run: npx tsx --tsconfig tsconfig.json scripts/trade-guards.test.ts
const LIB = new URL('../src/lib/', import.meta.url).pathname

;(async () => {
  const G = await import(LIB + 'tradeGuards.ts')

  // Rollover window: 16:45–18:00 New York (21:45–23:00 UK in winter).
  assert.equal(G.inSpreadWindow(Date.parse('2026-12-20T22:02:00Z')), true)  // Sunday reopen
  assert.equal(G.inSpreadWindow(Date.parse('2026-12-21T21:44:00Z')), false)
  assert.equal(G.inSpreadWindow(Date.parse('2026-12-21T21:45:00Z')), true)
  assert.equal(G.inSpreadWindow(Date.parse('2026-12-21T22:59:00Z')), true)
  assert.equal(G.inSpreadWindow(Date.parse('2026-12-21T23:00:00Z')), false)
  assert.equal(G.inSpreadWindow(Date.parse('2026-12-21T10:00:00Z')), false)
  // Summer (EDT): 16:45 New York is 20:45 UTC.
  assert.equal(G.inSpreadWindow(Date.parse('2026-07-06T20:50:00Z')), true)
  assert.equal(G.inSpreadWindow(Date.parse('2026-07-06T22:05:00Z')), false)

  // Exposure: the four dollar-long SELLs from the Sunday reopen.
  const open = [
    { instrument: 'EUR_USD', units: -625236 },
    { instrument: 'NZD_USD', units: -593292 },
  ]
  assert.match(G.exposureBlock(open, 'AUD_USD', -468972)!, /2 open trades already bet on the US dollar going up/)
  assert.equal(G.exposureBlock(open, 'AUD_USD', 468972), null)           // the other way is fine
  assert.equal(G.exposureBlock(open, 'EUR_JPY', -328125), null)          // short EUR, long JPY: new legs
  assert.match(G.exposureBlock(open, 'USD_JPY', 100000)!, /US dollar going up/) // BUY USD/JPY is long USD too
  assert.equal(G.exposureBlock([open[0]], 'GBP_USD', -1000), null)       // only one so far
  assert.match(G.exposureBlock([...open, { instrument: 'EUR_JPY', units: -1 }], 'EUR_GBP', -1)!, /euro going down/)
  assert.equal(G.exposureBlock([], 'XAU_USD', 5), null)
  // Indices are their own bet: a USA 30 short isn't a dollar bet.
  assert.equal(G.exposureBlock(open, 'US30_USD', -3), null)
  assert.match(G.exposureBlock([{ instrument: 'UK100_GBP', units: 2 }, { instrument: 'UK100_GBP', units: 1 }], 'UK100_GBP', 1)!, /the UK 100 going up/)
  console.log('trade guards ok')
})()
