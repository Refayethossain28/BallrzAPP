// The AI trading diary: one short video per trading day ("Day 12 of letting
// an AI trade a £100,000 account"), made from the owner's OANDA DEMO account.
// This file is pure (tested in scripts/diary.test.ts): the numbers, the
// spoken script and the caption. The snapshot is taken by src/server/diary.ts,
// the voice is made by functions-voice/, the video is drawn by
// src/lib/diaryRenderer.ts.

export interface DiaryTrade {
  instrument: string        // 'EUR/USD'
  side: 'BUY' | 'SELL'
  pl: number                // realised profit or loss, account currency
}

export interface DiaryStats {
  date: string              // UTC trading day, YYYY-MM-DD
  day: number               // day number of the experiment (calendar days, day 1 = start)
  nextDay: number           // the day number of the next weekday
  currency: string          // account currency, e.g. 'GBP'
  startBalance: number
  balance: number
  openTrades: number
  closed: DiaryTrade[]      // trades closed since the last diary, newest first
  opened: number            // trades opened since the last diary
  charts: number            // charts the autopilot analysed today
}

export interface DiaryLine { start: number; cap: number; text: string }

// The video's scene slots (seconds), shared by the script and the renderer.
export const DIARY_DURATION = 20
export const DIARY_SCENES = {
  hook: [0, 3.3], account: [3.3, 7.0], today: [7.0, 12.4], open: [12.4, 15.6], outro: [15.6, 17.9], cta: [17.6, 20],
} as const

const DAY_MS = 86_400_000
const dayIndex = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS)
export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))

// Day 1 is the start date itself; weekends still count, so Friday's day 5 is
// followed by Monday's day 8.
export function dayNumber(startDate: string, date: string): number {
  return Math.max(1, dayIndex(date) - dayIndex(startDate) + 1)
}

// The next weekday after `date` (Friday → Monday).
export function nextWeekday(date: string): string {
  let i = dayIndex(date) + 1
  for (;;) {
    const wd = new Date(i * DAY_MS).getUTCDay()
    if (wd !== 0 && wd !== 6) return new Date(i * DAY_MS).toISOString().slice(0, 10)
    i++
  }
}

export const isWeekday = (date: string) => { const wd = new Date(`${date}T00:00:00Z`).getUTCDay(); return wd !== 0 && wd !== 6 }

// ── Spoken numbers (British: "a hundred and one thousand, two hundred") ──

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function under1000(n: number, lead: boolean): string {
  const h = Math.floor(n / 100), r = n % 100
  const rest = r === 0 ? '' : r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? '-' + ONES[r % 10] : '')
  if (!h) return rest
  const hs = (h === 1 && lead ? 'a' : ONES[h]) + ' hundred'
  return rest ? `${hs} and ${rest}` : hs
}

export function numberWords(value: number): string {
  let n = Math.round(Math.abs(value))
  if (n === 0) return 'zero'
  const parts: string[] = []
  const groups: [number, string][] = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]
  for (const [size, name] of groups) {
    if (n >= size) {
      const g = Math.floor(n / size)
      parts.push(`${g === 1 && !parts.length ? 'a' : under1000(g, !parts.length)} ${name}`)
      n %= size
    }
  }
  if (n) parts.push(n < 100 && parts.length ? `and ${under1000(n, false)}` : under1000(n, !parts.length))
  return parts.join(', ').replace(/, and /g, ' and ')
}

export function ordinalWords(n: number): string {
  const w = numberWords(n)
  const irregular: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' }
  const m = w.match(/^(.*?)([a-z]+)$/)!
  const last = m[2]
  const ord = irregular[last] ?? (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th')
  return m[1] + ord
}

const CURRENCY_WORD: Record<string, [string, string]> = { GBP: ['pound', 'pounds'], USD: ['dollar', 'dollars'], EUR: ['euro', 'euros'] }
export function moneyWords(amount: number, currency: string): string {
  const [one, many] = CURRENCY_WORD[currency] ?? ['', '']
  const n = Math.round(Math.abs(amount))
  return `${numberWords(n)}${one ? ' ' + (n === 1 ? one : many) : ''}`
}

// Short spoken amounts (the screen shows the exact figure): to the nearest
// 10 under 1,000, then "twelve hundred", "twenty-three hundred", then the
// nearest thousand.
export function spokenMoney(amount: number, currency: string): string {
  const [one, many] = CURRENCY_WORD[currency] ?? ['', '']
  let n = Math.round(Math.abs(amount))
  let words: string
  if (n < 1000) { n = n < 100 ? n : Math.round(n / 10) * 10; words = numberWords(n) }
  else if (n < 10_000) {
    n = Math.round(n / 100) * 100
    words = n % 1000 === 0 ? numberWords(n) : `${numberWords(n / 100)} hundred`
  } else { n = Math.round(n / 1000) * 1000; words = numberWords(n) }
  return `${words}${one ? ' ' + (n === 1 ? one : many) : ''}`
}

// A round "hundred grand" style phrase for the starting balance.
export function balancePhrase(amount: number, currency: string): string {
  const n = Math.round(amount)
  if (currency === 'GBP' && n === 100_000) return 'a hundred grand'
  return moneyWords(n, currency)
}

// ── Display ──────────────────────────────────────────────────────────────

const SYMBOL: Record<string, string> = { GBP: '£', USD: '$', EUR: '€' }
export function fmtMoney(amount: number, currency: string, decimals = 2): string {
  const s = Math.abs(amount).toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  const sym = SYMBOL[currency]
  return (amount < 0 ? '−' : '') + (sym ? sym + s : `${s} ${currency}`)
}
export const fmtSigned = (amount: number, currency: string, decimals = 2) =>
  (amount > 0 ? '+' : '') + fmtMoney(amount, currency, decimals)

export function summary(s: DiaryStats) {
  const change = s.balance - s.startBalance
  const todayPL = s.closed.reduce((a, t) => a + t.pl, 0)
  const wins = s.closed.filter(t => t.pl > 0).length
  const losses = s.closed.filter(t => t.pl < 0).length
  return { change, changePct: s.startBalance ? change / s.startBalance * 100 : 0, todayPL, wins, losses }
}

// ── Script ───────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many = one + 's') => `${numberWords(n)} ${n === 1 ? one : many}`
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function diaryLines(s: DiaryStats): DiaryLine[] {
  const { change, todayPL, wins, losses } = summary(s)
  const S = DIARY_SCENES
  const lines: DiaryLine[] = []
  const at = (slot: readonly [number, number], text: string, lead = 0.15) =>
    lines.push({ start: slot[0] + lead, cap: Math.round((slot[1] - slot[0] - lead - 0.15) * 10) / 10, text })

  at(S.hook, `Day ${numberWords(s.day)} of letting an AI trade ${balancePhrase(s.startBalance, s.currency)}.`)

  const big = Math.abs(change) >= 1
  at(S.account, !big ? 'The account is exactly where it started.'
    : `The account is ${change > 0 ? 'up' : 'down'} ${spokenMoney(change, s.currency)} since day one.`)

  let today: string
  if (s.closed.length) {
    const all = (n: number, what: string) => n === 1 ? `A ${what.slice(0, -1).replace(/e$/, '')}.` : n === 2 ? `Both were ${what}.` : `All ${numberWords(n)} were ${what}.`
    const result = wins && losses ? cap(`${plural(wins, 'win')}, ${plural(losses, 'loss', 'losses')}.`)
      : wins ? all(wins, 'wins') : losses ? all(losses, 'losses') : 'All at break-even.'
    const pl = Math.abs(todayPL) >= 1 ? ` ${todayPL > 0 ? 'Up' : 'Down'} ${spokenMoney(todayPL, s.currency)} today.` : ''
    today = `${cap(plural(s.closed.length, 'trade'))} closed. ${result}${pl}`
  } else if (s.opened) {
    today = `Today it opened ${plural(s.opened, 'trade')}. None have closed yet.`
  } else if (s.charts) {
    today = `No trades today. It checked ${plural(s.charts, 'chart')} and passed on all of them.`
  } else {
    today = 'No trades today. Nothing looked good enough.'
  }
  at(S.today, today)

  at(S.open, s.openTrades ? `${cap(plural(s.openTrades, 'trade'))} still open going into tomorrow.` : 'No trades left open overnight.')
  at(S.outro, s.day < 30 ? 'Up or down after thirty days?' : 'Every day posted. Wins and losses.')
  at(S.cta, `Follow for day ${numberWords(s.nextDay)}.`, 0.3)
  return lines
}

// ── Caption ──────────────────────────────────────────────────────────────

export function diaryCaption(s: DiaryStats): string {
  const { change, todayPL, wins, losses } = summary(s)
  const start = fmtMoney(s.startBalance, s.currency, 0)
  const today = s.closed.length
    ? `Today: ${s.closed.length} trade${s.closed.length === 1 ? '' : 's'} closed, ${wins} win${wins === 1 ? '' : 's'} and ${losses} loss${losses === 1 ? '' : 'es'} (${fmtSigned(todayPL, s.currency)}).`
    : s.opened ? `Today: ${s.opened} new trade${s.opened === 1 ? '' : 's'} opened, none closed yet.`
    : 'Today: no trades. The AI passed on every setup.'
  return [
    `Day ${s.day} of letting an AI trade a ${start} account.`,
    `Balance: ${fmtMoney(s.balance, s.currency)} (${fmtSigned(change, s.currency)} since day 1).`,
    today,
    'The AI picks every trade, I don’t touch them, and every loss gets posted too.',
    `Follow for Day ${s.nextDay}.`,
    '',
    'Demo account: practice money, not real funds. AI-generated analysis for education, not financial advice. CFDs are high-risk.',
    '',
    '#forex #tradingai #ai #demoaccount #forextrader #challenge #day' + s.day,
  ].join('\n')
}
