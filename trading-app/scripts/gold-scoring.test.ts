import assert from 'node:assert/strict'
// Run: npx tsx --tsconfig tsconfig.json scripts/gold-scoring.test.ts
const LIB = new URL('../src/lib/', import.meta.url).pathname

;(async () => {
  const S = await import(LIB + 'scoring.ts')

  // Metals never go to Yahoo (futures only there); currencies still do.
  for (const g of ['XAU/USD', 'XAUUSD', 'gold', 'GOLD/USD', 'XAG/USD']) {
    assert.equal(S.isMetal(g), true, g); assert.equal(S.toYahooSymbol(g), null, g)
  }
  assert.equal(S.isMetal('EUR/USD'), false)
  for (const i of ['USA 30', 'Japan 225', 'UK 100']) { assert.equal(S.spotOnly(i), true, i); assert.equal(S.toYahooSymbol(i), null, i) }
  assert.equal(S.spotOnly('GBP/CHF'), false)
  assert.equal(S.toYahooSymbol('EUR/USD'), 'EURUSD=X')

  // A spot SELL at 2650 with its stop at 2665. Futures sat ~25 above spot,
  // so futures "touched" the stop at once; spot fell to the target instead.
  const opened = Date.parse('2026-12-20T22:10:00Z')
  const plan = { id: 'g1', instrument: 'XAU/USD', verdict: 'SELL', takeProfit1: '2630', stopLoss: '2665', createdAt: new Date(opened).toISOString() }
  const h = (i: number, high: number, low: number) => ({ t: Date.parse('2026-12-20T22:00:00Z') + i * 3_600_000, high, low })
  const futures = [h(1, 2676, 2669), h(2, 2672, 2655)]
  const spot = [h(0, 2652, 2647), h(1, 2651, 2644), h(2, 2647, 2628)]
  assert.equal(S.scoreTrade(plan, futures), 'sl')                  // the bug
  assert.equal(S.scoreTrade(plan, spot), 'tp1')                    // what really happened

  // scoreTrades: metals use the spot feed, or stay open without one.
  let asked: [string, number] | null = null
  const r1 = await S.scoreTrades([plan], { spot: async (inst: string, from: number) => { asked = [inst, from]; return spot } })
  assert.deepEqual(r1, [{ id: 'g1', outcome: 'tp1' }])
  assert.deepEqual(asked, ['XAU/USD', opened])
  assert.deepEqual(await S.scoreTrades([plan]), [{ id: 'g1', outcome: null }])
  assert.deepEqual(await S.scoreTrades([plan], { spot: async () => { throw new Error('down') } }), [{ id: 'g1', outcome: null }])
  console.log('gold scoring ok')
})()
