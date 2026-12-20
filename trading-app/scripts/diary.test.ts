import assert from 'node:assert/strict'
// Run: npx tsx --tsconfig tsconfig.json scripts/diary.test.ts
const LIB = new URL('../src/lib/', import.meta.url).pathname

;(async () => {
  const D = await import(LIB + 'diary.ts')

  // Spoken numbers, British style.
  assert.equal(D.numberWords(0), 'zero')
  assert.equal(D.numberWords(7), 'seven')
  assert.equal(D.numberWords(42), 'forty-two')
  assert.equal(D.numberWords(100), 'a hundred')
  assert.equal(D.numberWords(240), 'two hundred and forty')
  assert.equal(D.numberWords(1240), 'a thousand, two hundred and forty')
  assert.equal(D.numberWords(1005), 'a thousand and five')
  assert.equal(D.numberWords(100000), 'a hundred thousand')
  assert.equal(D.numberWords(101240), 'a hundred and one thousand, two hundred and forty')
  assert.equal(D.numberWords(-350.4), 'three hundred and fifty')
  assert.equal(D.ordinalWords(1), 'first'); assert.equal(D.ordinalWords(30), 'thirtieth'); assert.equal(D.ordinalWords(22), 'twenty-second')
  assert.equal(D.moneyWords(-1, 'GBP'), 'one pound')
  assert.equal(D.moneyWords(1240.6, 'GBP'), 'a thousand, two hundred and forty-one pounds')
  assert.equal(D.balancePhrase(100000, 'GBP'), 'a hundred grand')
  assert.equal(D.spokenMoney(1240.6, 'GBP'), 'twelve hundred pounds')
  assert.equal(D.spokenMoney(-2345, 'GBP'), 'twenty-three hundred pounds')
  assert.equal(D.spokenMoney(3000, 'GBP'), 'three thousand pounds')
  assert.equal(D.spokenMoney(456, 'GBP'), 'four hundred and sixty pounds')
  assert.equal(D.spokenMoney(73.4, 'GBP'), 'seventy-three pounds')
  assert.equal(D.spokenMoney(1, 'GBP'), 'one pound')
  assert.equal(D.spokenMoney(15600, 'USD'), 'sixteen thousand dollars')

  // Day numbers: calendar days from the start; weekdays only next.
  assert.equal(D.dayNumber('2026-12-20', '2026-12-20'), 1)
  assert.equal(D.dayNumber('2026-12-20', '2026-12-21'), 2)
  assert.equal(D.dayNumber('2026-12-20', '2026-12-19'), 1)
  assert.equal(D.nextWeekday('2026-12-25'), '2026-12-28')   // Friday → Monday
  assert.equal(D.nextWeekday('2026-12-21'), '2026-12-22')
  assert.equal(D.isWeekday('2026-12-26'), false); assert.equal(D.isWeekday('2026-12-21'), true)
  assert.ok(D.isDate('2026-12-20')); assert.ok(!D.isDate('20-12-2026')); assert.ok(!D.isDate('2026-13-45'))

  const base = {
    date: '2026-12-21', day: 2, nextDay: 3, currency: 'GBP', startBalance: 100000, balance: 101240.55,
    openTrades: 2, closed: [], opened: 0, charts: 0,
  }

  // A day with wins and losses.
  let s = { ...base, closed: [{ instrument: 'GBP/USD', side: 'BUY', pl: 400 }, { instrument: 'EUR/USD', side: 'SELL', pl: -150 }, { instrument: 'XAU/USD', side: 'BUY', pl: 990 }] }
  let lines = D.diaryLines(s)
  assert.equal(lines.length, 6)
  assert.equal(lines[0].text, 'Day two of letting an AI trade a hundred grand.')
  assert.equal(lines[1].text, 'The account is up twelve hundred pounds since day one.')
  assert.equal(lines[2].text, 'Three trades closed. Two wins, one loss. Up twelve hundred pounds today.')
  assert.equal(lines[3].text, 'Biggest win: gold, nine hundred and ninety pounds.') // the day's notable moment
  assert.equal(lines[4].text, 'Up or down after thirty days?')
  assert.equal(lines[5].text, 'Follow for day three.')
  // Every line sits inside its scene and the lines don't overlap.
  for (let i = 0; i < lines.length; i++) {
    assert.ok(lines[i].cap > 1, `line ${i} has room`)
    if (i < lines.length - 1) assert.ok(lines[i].start + lines[i].cap <= lines[i + 1].start, `line ${i} ends before the next`)
  }
  assert.ok(lines[5].start + lines[5].cap <= D.DIARY_DURATION)

  // Quiet days, losing days, flat days.
  assert.match(D.diaryLines({ ...base, charts: 120, openTrades: 0 })[2].text, /^No trades today\. It checked a hundred and twenty charts/)
  assert.equal(D.diaryLines({ ...base, charts: 0, openTrades: 0 })[3].text, 'No trades left open overnight.')
  assert.equal(D.diaryLines({ ...base, opened: 1 })[2].text, 'Today it opened one trade. None have closed yet.')
  assert.equal(D.diaryLines({ ...base, balance: 99500 })[1].text, 'The account is down five hundred pounds since day one.')
  assert.equal(D.diaryLines({ ...base, balance: 100000.4 })[1].text, 'The account is exactly where it started.')
  assert.equal(D.diaryLines({ ...base, closed: [{ instrument: 'X', side: 'BUY', pl: -50 }, { instrument: 'Y', side: 'BUY', pl: -20 }] })[2].text,
    'Two trades closed. Both were losses. Down seventy pounds today.')
  assert.equal(D.diaryLines({ ...base, closed: [{ instrument: 'X', side: 'BUY', pl: 5 }] })[2].text, 'One trade closed. A win. Up five pounds today.')
  assert.match(D.diaryLines({ ...base, closed: [1, 2, 3].map(() => ({ instrument: 'X', side: 'BUY', pl: -5 })) })[2].text, /All three were losses\./)
  assert.match(D.diaryLines({ ...base, closed: [{ instrument: 'X', side: 'BUY', pl: -5 }] })[2].text, /closed\. A loss\./)
  assert.equal(D.diaryLines({ ...base, day: 31, nextDay: 32 })[4].text, 'Every day posted. Wins and losses.')

  // "What happened today": one notable moment, else the open-trade line.
  assert.equal(D.diaryLines({ ...base, closed: [s.closed[0]] })[3].text, 'Two trades still open going into tomorrow.')
  assert.equal(D.sayPair('EUR/USD'), 'euro dollar'); assert.equal(D.sayPair('XAU/USD'), 'gold'); assert.equal(D.sayPair('ABC'), 'ABC')
  let note = D.todayNote({ ...s, events: { sameBet: 2, sameBetWhat: 'the US dollar going up', lowConfidence: 3 } })
  assert.equal(note.screen, '2 trades skipped: too much already riding on the US dollar going up')
  assert.equal(note.spoken, 'Two trades skipped, to avoid piling onto one bet.')
  note = D.todayNote({ ...base, closed: [{ instrument: 'EUR/USD', side: 'SELL', pl: -310.4 }, { instrument: 'GBP/USD', side: 'BUY', pl: 120 }] })
  assert.equal(note.screen, 'Biggest loss: EUR/USD SELL, −£310.40')
  assert.equal(note.spoken, 'Biggest loss: euro dollar, three hundred and ten pounds.')
  assert.equal(D.todayNote({ ...base, events: { lowConfidence: 1 } }).spoken, 'One call skipped. It wasn\'t sure enough.')
  note = D.todayNote({ ...base, charts: 48, events: { calls: 6 } })
  assert.equal(note.screen, 'It said “no trade” on 42 of 48 charts')
  assert.equal(note.spoken, 'It said no trade on eighty-eight percent of the charts.')
  assert.equal(D.todayNote({ ...base, charts: 20, events: { calls: 2 } }).spoken, 'It said no trade on eighteen of twenty charts.')
  assert.equal(D.todayNote({ ...base, charts: 48 }), null)           // older days: no call count, no note
  assert.equal(D.todayNote({ ...base, charts: 3, events: { calls: 0 } }), null)
  assert.equal(D.todayNote(base), null)
  assert.match(D.diaryCaption({ ...base, events: { lowConfidence: 2 } }), /Also today: 2 calls skipped: the AI wasn’t confident enough\./)
  // Every possible note fits its slot when spoken at up to 1.5x: keep them short.
  for (const n of [D.todayNote({ ...s, events: { sameBet: 12, sameBetWhat: 'the Australian dollar going down' } }),
    D.todayNote({ ...base, charts: 777, events: { calls: 12 } })]) assert.ok(n.spoken.split(' ').length <= 14, n.spoken)

  // Caption: real numbers, demo label, losses shown.
  const cap = D.diaryCaption(s)
  assert.match(cap, /^Day 2 of letting an AI trade a £100,000 account\./)
  assert.match(cap, /Balance: £101,240\.55 \(\+£1,240\.55 since day 1\)\./)
  assert.match(cap, /3 trades closed, 2 wins and 1 loss \(\+£1,240\.00\)/)
  assert.match(cap, /Demo account: practice money/)
  assert.match(cap, /not financial advice/)
  assert.match(cap, /#day2$/)
  assert.equal(D.fmtSigned(-12.5, 'GBP'), '−£12.50')

  console.log('diary: all assertions pass')
})()
