import assert from 'node:assert/strict'
// Run: npx tsx --tsconfig tsconfig.json scripts/autopilot.test.ts
const SRV = new URL('../src/server/', import.meta.url).pathname

;(async () => {
  const A = await import(SRV + 'autopilot.ts')
  const S = await import(SRV + 'signals.ts')
  const C = await import(SRV + 'chartImage.ts')

  const slots = A.AUTOPILOT_PAIRS.length * A.AUTOPILOT_TIMEFRAMES.length
  const now = Date.parse('2026-12-21T10:07:00Z') // a Monday

  // Never scanned: everything is due, longest timeframe first among equals.
  let due = A.dueSlots(now, {}, new Set())
  assert.equal(due.length, slots)
  assert.equal(due[0].tf.g, 'D')

  // Scanned at 10:01: 1h not due until 11:00, 4h until 12:00, daily until midnight UTC.
  const intraday = A.AUTOPILOT_PAIRS.length * (A.AUTOPILOT_TIMEFRAMES.length - 1)
  const at = Date.parse('2026-12-21T10:01:00Z')
  const scanned: Record<string, { lastScanAt: number; openPlanId?: string | null }> = {}
  for (const p of A.AUTOPILOT_PAIRS) for (const t of A.AUTOPILOT_TIMEFRAMES) scanned[A.slotId(p, t.g)] = { lastScanAt: at }
  assert.equal(A.dueSlots(now, scanned, new Set()).length, 0)
  assert.equal(A.dueSlots(Date.parse('2026-12-21T10:16:00Z'), scanned, new Set()).length, 0)
  due = A.dueSlots(Date.parse('2026-12-21T11:00:30Z'), scanned, new Set())
  assert.equal(due.length, A.AUTOPILOT_PAIRS.length)
  assert.ok(due.every((d: { tf: { g: string } }) => d.tf.g === 'H1'))
  due = A.dueSlots(Date.parse('2026-12-21T12:00:30Z'), scanned, new Set())
  assert.equal(due.length, intraday)
  assert.ok(!due.some((d: { tf: { g: string } }) => d.tf.g === 'D'))
  due = A.dueSlots(Date.parse('2026-12-22T00:00:30Z'), scanned, new Set())
  assert.equal(due.length, slots)
  assert.ok(A.onePerPair(due).every((d: { tf: { g: string } }) => d.tf.g === 'D'))

  // A slot whose last call is still open waits, whatever the time.
  scanned[A.slotId('EUR_USD', 'H1')].openPlanId = 'p1'
  due = A.dueSlots(Date.parse('2026-12-21T11:00:30Z'), scanned, new Set(['p1']))
  assert.equal(due.length, A.AUTOPILOT_PAIRS.length - 1)
  assert.ok(!due.some((d: { pair: string; tf: { g: string } }) => d.pair === 'EUR_USD' && d.tf.g === 'H1'))
  // ...and so do the market's other timeframes, even when their candles are new.
  due = A.dueSlots(Date.parse('2026-12-21T12:00:30Z'), scanned, new Set(['p1']))
  assert.equal(due.length, intraday - (A.AUTOPILOT_TIMEFRAMES.length - 1))
  assert.ok(!due.some((d: { pair: string }) => d.pair === 'EUR_USD'))
  // A batch takes one timeframe per market, longest first.
  const batch = A.onePerPair(A.dueSlots(Date.parse('2026-12-21T12:00:30Z'), scanned, new Set()))
  assert.equal(batch.length, A.AUTOPILOT_PAIRS.length)
  assert.ok(batch.every((d: { tf: { g: string } }) => d.tf.g === 'H4'))
  // Once that plan settles, it's due again.
  assert.equal(A.dueSlots(Date.parse('2026-12-21T11:00:30Z'), scanned, new Set()).length, A.AUTOPILOT_PAIRS.length)

  // Weekend.
  assert.equal(A.marketClosedNow(Date.parse('2026-12-19T12:00:00Z')), true)  // Saturday
  assert.equal(A.marketClosedNow(Date.parse('2026-12-18T22:30:00Z')), true)  // Friday night
  assert.equal(A.marketClosedNow(Date.parse('2026-12-20T13:00:00Z')), true)  // Sunday afternoon
  assert.equal(A.marketClosedNow(Date.parse('2026-12-20T21:30:00Z')), false) // Sunday evening
  assert.equal(A.marketClosedNow(now), false)

  // Stale candles (holiday, halted market) don't get analysed.
  const c = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, complete: true })
  assert.equal(A.candlesFresh([c(now - 20 * 60_000)], 15 * 60_000, now), true)
  assert.equal(A.candlesFresh([c(now - 3 * 3600_000)], 15 * 60_000, now), false)
  assert.equal(A.candlesFresh([], 15 * 60_000, now), false)

  // Settings are clamped.
  assert.deepEqual(A.sanitizeAutopilot({ maxScansPerDay: 1_000_000, enabled: true }), { enabled: true, placeOnDemo: true, maxScansPerDay: 5000 })
  assert.deepEqual(A.sanitizeAutopilot({ maxScansPerDay: -3 as number }), { ...A.AUTOPILOT_DEFAULTS, maxScansPerDay: 0 })
  assert.equal(A.AUTOPILOT_DEFAULTS.enabled, false)

  // Public results keep autopilot and screenshot plans apart.
  const doc = (outcome: string, source?: string) => ({
    createdAt: '2026-12-15T10:00:00.000Z', instrument: 'EUR/USD', timeframe: '1h', verdict: 'BUY', confidence: 70,
    entry: '1.1000', stopLoss: '1.0980', takeProfit1: '1.1040', outcome, ...(source ? { source } : {}),
  })
  const r = S.summarize([doc('tp1'), doc('sl'), doc('tp1', 'autopilot'), doc('tp1', 'autopilot'), doc('sl', 'autopilot'), doc('open', 'autopilot')])
  assert.equal(r.wins, 3); assert.equal(r.losses, 2)
  assert.deepEqual(r.bySource.screenshots, { plans: 2, wins: 1, losses: 1, winRate: 0.5, avgR: 0.5 })
  assert.equal(r.bySource.autopilot.plans, 4)
  assert.equal(r.bySource.autopilot.wins, 2)
  assert.equal(r.recent.filter((x: { auto: boolean }) => x.auto).length, 3)

  // The chart image: a real PNG with the market's name in it.
  const candles = Array.from({ length: 60 }, (_, i) => ({ t: now - (60 - i) * 3600_000, o: 1.1 + i * 1e-4, c: 1.1 + i * 1e-4 + 5e-5, h: 1.1 + i * 1e-4 + 1e-4, l: 1.1 + i * 1e-4 - 1e-4, complete: true }))
  assert.match(C.chartSvg(candles, 'EUR/USD', '1h'), /EUR\/USD/)
  const days = Array.from({ length: 30 }, (_, i) => ({ t: Date.parse('2026-11-01T22:00:00Z') + i * 86400_000, o: 1.1, h: 1.11, l: 1.09, c: 1.105, complete: true }))
  const daySvg = C.chartSvg(days, 'EUR/USD', 'Daily')
  assert.match(daySvg, />4 Nov</) // the 3 Nov 22:00 candle is 4 Nov's trading day
  assert.ok(!/\d\d:\d\d</.test(daySvg))
  const png = await C.chartPng(candles, 'EUR/USD', '1h')
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert.equal(C.decimalsFor(1.1), 5); assert.equal(C.decimalsFor(156.2), 3); assert.equal(C.decimalsFor(2650), 2)

  console.log('autopilot tests passed')
})().catch(err => { console.error(err); process.exit(1) })
