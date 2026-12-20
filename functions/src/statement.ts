/**
 * Business statements — the month's billable items for one client, built from
 * their bookings: completed journeys at the fare charged, and late
 * cancellation fees actually taken. Used by the app's Corporate account screen
 * (re-exported by the engine, apexvip-web/src/engine.ts) and by the
 * emailStatement callable, so both show the same figures.
 *
 * Pure and dependency-free on purpose: one implementation, imported by both.
 */

export interface StatementBooking {
  ref?: unknown;
  date?: unknown;
  time?: unknown;
  pickup?: unknown;
  dropoff?: unknown;
  airport?: unknown;
  serviceLabel?: unknown;
  status?: unknown;
  price?: unknown;
  vat?: unknown;
  costCode?: unknown;
  paymentStatus?: unknown;
  stripeCapturedMinor?: unknown;
}

export interface StatementLine {
  date: string;
  time: string;
  ref: string;
  journey: string;
  service: string;
  costCode: string;
  kind: 'journey' | 'cancellation';
  amount: number;
  vat: number;
}

export interface Statement {
  month: string;
  lines: StatementLine[];
  count: number;
  total: number;
  vat: number;
  net: number;
  byCostCode: Array<{ code: string; count: number; total: number }>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** A cost code as a client typed it: printable, single-spaced, at most 40. */
export function cleanCostCode(raw: unknown): string {
  return str(raw).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** "2026-12" → "December 2026" (en-GB). */
export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const i = Number(m[2]) - 1;
  return i >= 0 && i < 12 ? `${names[i]} ${m[1]}` : month;
}

/** What a booking puts on a statement, or null when nothing was charged. */
export function statementLine(b: StatementBooking): StatementLine | null {
  const date = str(b.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const base = {
    date,
    time: /^\d{1,2}:\d{2}$/.test(str(b.time)) ? str(b.time) : '',
    ref: str(b.ref).slice(0, 40),
    journey: [str(b.pickup), str(b.airport) || str(b.dropoff)].filter(Boolean).join(' to ').slice(0, 160),
    costCode: cleanCostCode(b.costCode),
  };
  if (b.status === 'completed') {
    const amount = r2(Math.max(0, Number(b.price) || 0));
    if (!amount) return null;
    const v = Number(b.vat);
    return { ...base, kind: 'journey', service: str(b.serviceLabel) || 'Journey', amount, vat: r2(Number.isFinite(v) && v >= 0 && v <= amount ? v : amount / 6) };
  }
  if (b.status === 'cancelled' && b.paymentStatus === 'cancel_fee_captured') {
    const amount = r2(Math.max(0, Number(b.stripeCapturedMinor) || 0) / 100);
    if (!amount) return null;
    return { ...base, kind: 'cancellation', service: 'Late cancellation fee', amount, vat: r2(amount / 6) };
  }
  return null;
}

/** Months (YYYY-MM) with something billed, newest first. */
export function statementMonths(bookings: StatementBooking[]): string[] {
  const set = new Set<string>();
  for (const b of bookings || []) { const l = statementLine(b); if (l) set.add(l.date.slice(0, 7)); }
  return [...set].sort().reverse();
}

/** One month's statement: lines in date order, totals, and spend per cost code. */
export function buildStatement(bookings: StatementBooking[], month: string): Statement {
  const lines = (bookings || [])
    .map(statementLine)
    .filter((l): l is StatementLine => !!l && l.date.slice(0, 7) === month)
    .sort((a, b) => (a.date + a.time + a.ref).localeCompare(b.date + b.time + b.ref));
  const total = r2(lines.reduce((s, l) => s + l.amount, 0));
  const vat = r2(lines.reduce((s, l) => s + l.vat, 0));
  const codes = new Map<string, { code: string; count: number; total: number }>();
  for (const l of lines) {
    const c = codes.get(l.costCode) || { code: l.costCode, count: 0, total: 0 };
    c.count++; c.total = r2(c.total + l.amount);
    codes.set(l.costCode, c);
  }
  const byCostCode = [...codes.values()].sort((a, b) => (a.code === '') !== (b.code === '') ? (a.code === '' ? 1 : -1) : a.code.localeCompare(b.code));
  return { month, lines, count: lines.length, total, vat, net: r2(total - vat), byCostCode };
}

// A spreadsheet treats a cell starting with = + - @ as a formula; prefix it.
function csvCell(v: string | number): string {
  let s = typeof v === 'number' ? v.toFixed(2) : v;
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The statement as CSV for a spreadsheet or an accounts package. */
export function statementCsv(s: Statement): string {
  const rows: Array<Array<string | number>> = [['Date', 'Time', 'Reference', 'Journey', 'Service', 'Cost code', 'Amount (GBP)', 'of which VAT (GBP)']];
  for (const l of s.lines) rows.push([l.date, l.time, l.ref, l.journey, l.service, l.costCode, l.amount, l.vat]);
  rows.push(['Total', '', '', '', '', '', s.total, s.vat]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-03" → "3 Dec 2026". */
export function dayLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return date;
  return `${Number(m[3])} ${MONTHS_SHORT[Number(m[2]) - 1]} ${m[1]}`;
}

const gbp = (n: number) => '£' + n.toFixed(2);

/** Who to ask for a VAT invoice; the same address the app shows. */
export const STATEMENT_CONTACT = 'concierge@apexvip.com';

/**
 * The statement (or, for one booking, the receipt) as plain text: the email
 * body, and what the app shares or copies. Says plainly what it is and is not.
 */
export function statementText(s: Statement, kind: 'statement' | 'receipt' = 'statement'): string {
  const out: string[] = [];
  const one = kind === 'receipt' && s.lines.length === 1 ? s.lines[0] : null;
  out.push(one ? `ApexVIP receipt ${one.ref}`.trim() : `ApexVIP statement for ${monthLabel(s.month)}`, '');
  for (const l of s.lines) {
    out.push(`${dayLabel(l.date)}${l.time ? ' ' + l.time : ''}  ${l.ref}  ${gbp(l.amount)}`.trim());
    if (l.journey) out.push(l.journey);
    out.push(l.service + (l.costCode ? `, cost code ${l.costCode}` : ''), '');
  }
  if (!s.lines.length) out.push('Nothing was charged this month.', '');
  if (!one) out.push(`Journeys and fees: ${s.count}`);
  out.push(`Total charged: ${gbp(s.total)}`, `of which VAT: ${gbp(s.vat)}`, `Before VAT: ${gbp(s.net)}`);
  if (!one && s.byCostCode.some((c) => c.code)) {
    out.push('', 'By cost code');
    for (const c of s.byCostCode) out.push(`${c.code || 'No cost code'}: ${gbp(c.total)} (${c.count})`);
  }
  out.push('', `This ${kind} lists what was charged to your card. It is not a VAT invoice. For one, email ${STATEMENT_CONTACT} with the reference${one ? '' : 's'}.`);
  return out.join('\n') + '\n';
}
