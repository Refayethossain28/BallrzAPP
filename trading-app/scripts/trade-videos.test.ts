import assert from 'node:assert/strict'
// Run: npx tsx --tsconfig tsconfig.json scripts/trade-videos.test.ts
const LIB = new URL('../src/lib/', import.meta.url).pathname

;(async () => {
  const V = await import(LIB + 'tradeVideo.ts')
  const R = await import(LIB + 'videoRenderer.ts')

  const plan = (id: string, outcome: string, scoredAt: string | undefined, extra: Record<string, unknown> = {}) => ({
    id, instrument: 'EUR/USD', timeframe: '4H', verdict: 'BUY', confidence: 72,
    entry: '1.1000', stopLoss: '1.0980', takeProfit1: '1.1040', outcome,
    createdAt: '2026-12-10T10:00:00.000Z', scoredAt, ...extra,
  })
  const plans = [
    plan('a', 'tp1', '2026-12-11T10:00:00.000Z'),
    plan('b', 'sl', '2026-12-12T10:00:00.000Z', { verdict: 'SELL', entry: '1.1000', stopLoss: '1.1020', takeProfit1: '1.0950' }),
    plan('c', 'open', undefined),
    plan('d', 'no_trade', undefined, { verdict: 'NEUTRAL' }),
    plan('e', 'expired', '2026-12-13T10:00:00.000Z'),
    plan('f', 'tp1', '2026-11-01T10:00:00.000Z'),
    plan('g', 'tp1', '2026-12-12T12:00:00.000Z', { entry: 'n/a' }),  // unreadable levels: skipped
  ]

  // Plan results: settled plans only, wins AND losses, newest first.
  let items = V.buildVideoItems(plans, [])
  assert.deepEqual(items.map((i: { id: string }) => i.id), ['b', 'a', 'f'])
  const [b, a] = items
  assert.equal(a.source, 'plan'); assert.equal(a.outcome, 'win'); assert.equal(a.r, 2)
  assert.equal(b.outcome, 'loss'); assert.equal(b.r, -1)

  // The record as it stood at each result (only plans settled by then).
  assert.deepEqual(a.record, { wins: 2, losses: 0, weekWins: 1, weekLosses: 0 })
  assert.deepEqual(b.record, { wins: 2, losses: 1, weekWins: 1, weekLosses: 1 })
  assert.deepEqual(V.recordAt(plans, '2026-12-13T00:00:00.000Z'), { wins: 3, losses: 1, weekWins: 2, weekLosses: 1 })

  // A demo trade closed on OANDA: labelled demo, real P/L, R from the sized risk.
  // Plan c is still open by candles (closed by hand), it still gets a demo video.
  items = V.buildVideoItems(plans, [
    { planId: 'c', state: 'CLOSED', realizedPL: 6.5, currency: 'GBP', fillPrice: 1.1001, closePrice: 1.1014, closeTime: '2026-12-14T09:00:00.000Z', riskAmount: 10 },
    { planId: 'a', state: 'CLOSED', realizedPL: -10, currency: 'GBP', fillPrice: 1.1001, closePrice: 1.0980, closeTime: '2026-12-11T09:00:00.000Z', riskAmount: 10 },
    { planId: 'f', state: 'OPEN', realizedPL: 0, currency: 'GBP', fillPrice: 1.1, closePrice: null, closeTime: null, riskAmount: 10 },
  ])
  const byId = Object.fromEntries(items.map((i: { id: string }) => [i.id, i]))
  assert.equal(byId.c.source, 'demo'); assert.equal(byId.c.outcome, 'win'); assert.equal(byId.c.r, 0.65)
  assert.deepEqual(byId.c.demo, { pl: 6.5, currency: 'GBP', fillPrice: 1.1001, closePrice: 1.1014 })
  // The demo result wins over the candle-scored one for the same plan (one video per plan).
  assert.equal(byId.a.source, 'demo'); assert.equal(byId.a.outcome, 'loss'); assert.equal(byId.a.r, -1)
  assert.equal(byId.f.source, 'plan') // still open on OANDA: the plan result is used
  assert.equal(items.length, 4)

  // Captions: what kind of result, the record, the risk line; losses say so.
  const capWin = V.captionFor(byId.f), capLoss = V.captionFor(b), capDemo = V.captionFor(byId.c)
  assert.match(capWin, /^EUR\/USD 4H BUY: hit take profit ✅ \+2\.0R\./)
  assert.match(capWin, /no money traded/)
  assert.match(capLoss, /stopped out ❌ −1\.0R\. We post the losses too\./)
  assert.match(capDemo, /OANDA demo account \(practice money\): \+£6\.50/)
  for (const c of [capWin, capLoss, capDemo]) {
    assert.match(c, /Not financial advice/)
    assert.match(c, /#forex #eurusd/)
  }
  assert.match(V.captionFor({ ...b, instrument: 'XAU/USD' }), /#gold #xauusd/)
  assert.equal(b.auto, false)
  const autoItem = V.buildVideoItems([plan('z', 'sl', '2026-12-12T10:00:00.000Z', { source: 'autopilot' })], [])[0]
  assert.equal(autoItem.auto, true)
  assert.match(V.captionFor(autoItem), /on its own \(autopilot\)/)

  // Chart planning: entry candle, hit candle and long trades merged.
  const H = 3600_000, t0 = Date.parse('2026-12-10T00:00:00.000Z')
  const candles = Array.from({ length: 60 }, (_, i) => {
    const p = 1.0995 + (i >= 20 ? (i - 20) * 0.0002 : 0)
    return { t: t0 + i * H, o: p, h: p + 0.0001, l: p - 0.0001, c: p }
  })
  const win = { ...a, createdAt: new Date(t0 + 10 * H).toISOString() }
  const ch = R.planChart(win, candles)
  assert.ok(ch)
  assert.equal(ch.hit, 'tp')
  assert.equal(ch.entryIdx, 10)                     // 24 back is past the start: kept from 0
  assert.ok(candles[ch.hitIdx].h >= 1.104 && candles[ch.hitIdx - 1].h < 1.104)
  const long = Array.from({ length: 400 }, (_, i) => ({ t: t0 + i * H, o: 1.1, h: 1.1001, l: 1.0999, c: 1.1 }))
  const merged = R.planChart({ ...win, createdAt: new Date(t0 + 100 * H).toISOString() }, long, 70)
  assert.ok(merged && merged.candles.length <= 70)
  assert.equal(R.planChart(win, []), null)

  console.log('trade-videos tests passed')
})().catch(err => { console.error(err); process.exit(1) })
