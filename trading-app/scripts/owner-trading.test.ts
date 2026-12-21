import assert from 'node:assert/strict'
// Run: npx tsx --tsconfig tsconfig.json scripts/owner-trading.test.ts
const ROOT = new URL('../src/server/', import.meta.url).pathname
process.env.OANDA_API_TOKEN = 'test-token'; process.env.OANDA_ACCOUNT_ID = '101-004-1-001'

;(async () => {
  const T = await import(ROOT + 'ownerTrading.ts')
  const O = await import(ROOT + 'oanda.ts')

  // Instrument names
  for (const [i, o] of [['EUR/USD', 'EUR_USD'], ['eurusd', 'EUR_USD'], ['XAU/USD', 'XAU_USD'], ['Gold', 'XAU_USD'], ['XAUUSD', 'XAU_USD'], ['US500', null], ['Unknown', null], ['USA 30', 'US30_USD'], ['Japan 225', 'JP225_USD'], ['UK 100', 'UK100_GBP'], ['FTSE 100', 'UK100_GBP']])
    assert.equal(T.toOandaInstrument(String(i)), o, String(i))

  // Settings are clamped to safe bounds
  assert.deepEqual(T.sanitizeSettings({ riskPct: 50, maxOpenTrades: 0, dailyLossPct: -1, minConfidence: 150, enabled: false }),
    { enabled: false, riskPct: 2, maxOpenTrades: 1, dailyLossPct: 0.5, minConfidence: 100 })
  assert.deepEqual(T.sanitizeSettings({ riskPct: 'x' as unknown as number }), T.DEFAULT_SETTINGS)

  const inst = { name: 'EUR_USD', displayPrecision: 5, tradeUnitsPrecision: 0, minimumTradeSize: 1 }
  const plan = { verdict: 'BUY' as const, entry: '1.1000', stopLoss: '1.0980', takeProfit1: '1.1040', confidence: 70 }
  const q = (bid: number, ask: number, conv = 0.8) => ({ bid, ask, tradeable: true, lossToAccount: conv as number | null })

  // £1,000 at 1% = £10 risk; stop 0.0021 below ask; USD→GBP 0.8 → units = 10 / (0.0021*0.8) = 5952
  const s = T.sizeTrade(plan, q(1.0999, 1.1001), inst, 1000, 1)
  assert.ok(!('blocked' in s))
  assert.equal(s.units, 5952); assert.equal(s.side, 'BUY'); assert.equal(s.stopLoss, '1.09800'); assert.equal(s.takeProfit, '1.10400')
  assert.ok(s.riskAmount <= 10 && s.riskAmount > 9.99)
  assert.ok(Math.abs(s.rrNow - 0.0039 / 0.0021) < 1e-9)

  // SELL: negative units
  const sell = T.sizeTrade({ ...plan, verdict: 'SELL', stopLoss: '1.1020', takeProfit1: '1.0960' }, q(1.0999, 1.1001), inst, 1000, 1)
  assert.ok(!('blocked' in sell) && sell.units < 0)

  const blocked = (p: object, quote = q(1.0999, 1.1001)) => (T.sizeTrade({ ...plan, ...p }, quote, inst, 1000, 1) as { blocked?: string }).blocked
  assert.match(blocked({ stopLoss: '1.1010' })!, /wrong sides/)
  assert.match(blocked({}, q(1.0975, 1.0977))!, /past the stop/)
  assert.match(blocked({}, q(1.1041, 1.1043))!, /past the take profit/)
  assert.match(blocked({}, q(1.1008, 1.1010))!, /moved too far/)          // 0.001 / 0.002 = 0.5R drift
  assert.match(blocked({ takeProfit1: '1.1015' }, q(1.1004, 1.1005))!, /only 0\.40× the risk/)
  assert.match(blocked({}, { ...q(1.0999, 1.1001), tradeable: false })!, /closed/)
  assert.match(blocked({}, { ...q(1.0999, 1.1001), lossToAccount: null as number | null })!, /convert/)
  assert.match((T.sizeTrade(plan, q(1.0999, 1.1001), { ...inst, minimumTradeSize: 100000 }, 1000, 1) as { blocked: string }).blocked, /minimum size/)
  assert.match(blocked({ entry: 'n/a' })!, /could not be read/)

  // OANDA client against a fake server: demo host only, auth header, order body.
  const calls: Array<{ url: string; init: RequestInit }> = []
  O.setOandaFetch((async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.endsWith('/summary')) return json({ account: { balance: '1000', NAV: '1002.5', currency: 'GBP', openTradeCount: 1, unrealizedPL: '2.5', marginAvailable: '900' } })
    if (url.includes('/pricing')) return json({ prices: [{ tradeable: true, bids: [{ price: '1.0999' }], asks: [{ price: '1.1001' }] }], homeConversions: [{ currency: 'USD', accountLoss: '0.8' }, { currency: 'GBP', accountLoss: '1' }] })
    if (url.includes('/instruments?instruments=FOO_BAR')) return json({ errorMessage: 'Invalid value specified for instruments' }, 400)
    if (url.includes('/instruments')) return json({ instruments: [{ name: 'EUR_USD', displayPrecision: 5, tradeUnitsPrecision: 0, minimumTradeSize: '1' }] })
    if (url.endsWith('/orders')) return json({ orderFillTransaction: { price: '1.1001', tradeOpened: { tradeID: '42', units: '5952', price: '1.1001' } } }, 201)
    if (url.endsWith('/openTrades')) return json({ trades: [{ id: '42', instrument: 'EUR_USD', currentUnits: '5952', price: '1.1001', openTime: 't', unrealizedPL: '1.2', stopLossOrder: { price: '1.09800' }, takeProfitOrder: { price: '1.10400' } }] })
    return json({ errorMessage: 'Insufficient authorization' }, 401)
  }) as typeof fetch)

  const acct = await O.getAccount()
  assert.equal(acct.nav, 1002.5); assert.equal(acct.currency, 'GBP')
  assert.ok(calls[0].url.startsWith('https://api-fxpractice.oanda.com/v3/accounts/101-004-1-001/summary'))
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer test-token')
  assert.equal((await O.getQuote('EUR_USD', 'GBP')).lossToAccount, 0.8)
  assert.equal((await O.getQuote('EUR_GBP', 'GBP')).lossToAccount, 1)
  assert.equal(await O.getInstrument('FOO_BAR'), null)
  assert.equal((await O.getInstrument('EUR_USD'))!.minimumTradeSize, 1)
  const fill = await O.placeMarketOrder({ instrument: 'EUR_USD', units: -5952, stopLoss: '1.10200', takeProfit: '1.09600', comment: 'ApexFX plan abc' })
  assert.deepEqual(fill, { filled: true, tradeId: '42', price: 1.1001, units: 5952 })
  const order = JSON.parse(String(calls.at(-1)!.init.body)).order
  assert.equal(order.type, 'MARKET'); assert.equal(order.units, '-5952'); assert.equal(order.timeInForce, 'FOK')
  assert.equal(order.stopLossOnFill.price, '1.10200'); assert.equal(order.takeProfitOnFill.price, '1.09600')
  const trades = await O.getOpenTrades()
  assert.equal(trades[0].stopLoss, 1.098)
  await assert.rejects(O.closeTrade('42'), /token/)  // fake server answers 401 for unknown paths
  assert.ok(calls.every(c => c.url.startsWith('https://api-fxpractice.oanda.com/')))

  // Not configured → clear error, no network.
  delete process.env.OANDA_API_TOKEN
  assert.equal(O.oandaConfigured(), false)
  await assert.rejects(O.getAccount(), /not connected/)
  console.log('trading: all assertions pass')
})().catch(e => { console.error(e); process.exit(1) })
