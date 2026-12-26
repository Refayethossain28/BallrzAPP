/**
 * ApexVIP Lib — shared pure helpers extracted from the client app.
 *
 * First slice of the single-file → modules migration: the hotel-rate estimate
 * engine. Pure, deterministic, framework-free, and unit-tested
 * (scripts/test-apexvip-lib.mjs). UMD so it works in the browser (window.ApexLib)
 * and under Node require/vm for tests — same pattern as apexvip-core.js.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ApexLib = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Cache key for a quoted stay.
  function hotelRateKey(name, checkIn, nights, guests) {
    return `${name}|${checkIn}|${nights}|${guests}`;
  }

  // Deterministic 0..1 from a string seed, so a given hotel+date is stable across renders.
  function seed01(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 100000) / 100000;
  }

  // Local dynamic price estimate: varies by date, weekend, season, demand/lead-time,
  // occupancy and length-of-stay. Returns the same shape the live Cloud Function does.
  function estimateHotelRate(hotel, checkIn, nights, guests) {
    nights = Math.max(1, nights || 1); guests = Math.max(1, guests || 2);
    const SEASON = [null, .85, .85, .92, 1.0, 1.05, 1.12, 1.15, 1.10, 1.05, 1.0, .9, 1.08]; // by month 1..12
    const start = checkIn ? new Date(checkIn + 'T12:00:00') : new Date();
    const today = new Date(); today.setHours(12, 0, 0, 0);
    let sum = 0, minNightly = Infinity;
    for (let i = 0; i < nights; i++) {
      const d = new Date(start); d.setDate(d.getDate() + i);
      const dow = d.getDay();
      const weekend = (dow === 5 || dow === 6) ? 1.12 : (dow === 0 ? 1.0 : 0.97); // Fri/Sat premium, midweek softer
      const season = SEASON[d.getMonth() + 1];
      const noise = 0.95 + seed01(hotel.name + d.toISOString().slice(0, 10)) * 0.12; // stable ±
      const nightly = hotel.base * season * weekend * noise;
      sum += nightly; minNightly = Math.min(minNightly, nightly);
    }
    const leadDays = Math.round((start - today) / 86400000);
    const demand = leadDays <= 2 ? 1.08 : leadDays <= 10 ? 1.03 : leadDays >= 60 ? 0.96 : 1.0; // last-minute up, advance down
    const occ = guests >= 3 ? 1.10 : 1.0;
    const los = nights >= 7 ? 0.92 : nights >= 3 ? 0.96 : 1.0; // longer-stay discount
    const factor = demand * occ * los;
    sum *= factor; minNightly *= factor;
    const r5 = n => Math.round(n / 5) * 5;
    return {
      nightly: r5(sum / nights), from: r5(minNightly), total: r5(sum),
      nights, guests, currency: 'GBP', checkIn: start.toISOString().slice(0, 10),
      available: true, live: false, fetchedAt: Date.now()
    };
  }

  // ── Sales leads (admin console CRM) ──────────────────────────────────────
  // Dates are 'YYYY-MM-DD' strings; `today` is always passed in.

  // Days to wait after the 1st, 2nd and 3rd outreach. After the 4th there is
  // no next one: the sequence is finished (docs/apexvip-business-sales-kit.md).
  const LEAD_CADENCE = [3, 4, 7];

  function leadOutreachCount(lead) {
    return ((lead && lead.log) || []).filter((e) => e.k === 'email' || e.k === 'call').length;
  }

  // Next date to get in touch after `count` outreaches, moved off weekends.
  // '' when the sequence is finished.
  function leadNextDue(count, today) {
    const wait = LEAD_CADENCE[count - 1];
    if (!wait) return '';
    const d = new Date(today + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + wait);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  // Still being worked: not won, not lost, hasn't asked us to stop.
  function leadIsOpen(lead) {
    return !lead.optOut && lead.stage !== 'won' && lead.stage !== 'lost';
  }

  // Open leads with a next date, soonest first.
  function leadsDue(leads, today) {
    return leads.filter((l) => leadIsOpen(l) && l.nextDue)
      .map((l) => ({ lead: l, overdue: l.nextDue < today }))
      .sort((a, b) => (a.lead.nextDue < b.lead.nextDue ? -1 : a.lead.nextDue > b.lead.nextDue ? 1 : 0));
  }

  // Record an email, call or note. Returns the fields to save, or null when
  // the lead has asked not to be contacted and this would be outreach.
  function leadLogPatch(lead, kind, text, today, at) {
    const outreach = kind === 'email' || kind === 'call';
    if (outreach && lead.optOut) return null;
    const log = [{ k: kind, t: String(text || '').trim(), at }, ...(lead.log || [])];
    const patch = { log };
    if (outreach) {
      const early = !lead.stage || lead.stage === 'lead' || lead.stage === 'contacted';
      if (early) {
        patch.stage = 'contacted';
        patch.nextDue = leadNextDue(leadOutreachCount({ log }), today);
      }
    }
    return patch;
  }

  // Another lead with the same email, so an opted-out contact isn't re-added.
  function leadDuplicate(leads, email, exceptId) {
    const e = String(email || '').trim().toLowerCase();
    if (!e) return null;
    return leads.find((l) => l.id !== exceptId && String(l.email || '').trim().toLowerCase() === e) || null;
  }

  return {
    version: '1.1.0', hotelRateKey, seed01, estimateHotelRate,
    leadOutreachCount, leadNextDue, leadIsOpen, leadsDue, leadLogPatch, leadDuplicate,
  };
});
