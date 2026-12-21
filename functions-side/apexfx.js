/**
 * ApexFX (trading-app/) — real-time trade scoring as a scheduled function.
 *
 * Every 5 minutes: load every user's open journal trades (apexfx/{uid}/trades
 * with outcome == 'open'), walk hourly candles from Yahoo Finance (keyless)
 * since each trade opened, settle the ones that touched TP1 or SL, and send a
 * web push to each of that user's devices (apexfx/{uid}/pushSubs).
 *
 * This replaces the in-process worker (trading-app/src/server/scoreWorker.ts),
 * which needs an always-on server. On Firebase App Hosting the web app scales
 * to zero, so the schedule lives here instead. The scoring rules mirror
 * trading-app/src/lib/scoring.ts — keep the two in step.
 *
 * Push alerts are an ApexFX Pro feature: scoring runs for everyone (the
 * journal is free), but a push is only sent to a user whose cached
 * entitlement in apexfx_members/{uid} says Pro (or `comp: true`). The web
 * app keeps that cache fresh from Stripe whenever the user opens it, and
 * periodEnd bounds it, so this function needs no Stripe key of its own.
 * Keep the rule in step with toEntitlement in trading-app/src/server/billing.ts.
 *
 * Secrets (set BEFORE deploying — a missing secret fails the whole
 * side-apps deploy):
 *   APEXFX_VAPID_PRIVATE_KEY — private half of the web-push keypair whose
 *   public half is APEXFX_VAPID_PUBLIC_KEY below (and VAPID_PUBLIC_KEY in
 *   trading-app/apphosting.yaml).
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const webpush = require('web-push');
if (!admin.apps.length) admin.initializeApp();

const APEXFX_VAPID_PRIVATE_KEY = defineSecret('APEXFX_VAPID_PRIVATE_KEY');
const APEXFX_VAPID_PUBLIC_KEY =
  'BAE3maqNLtwgIOPP-s1v1zz7YQlLrG4OFc4KZwfVW2hfjnBeolv7TYdFQRmwGBbajACtMAegZcQT_5hSWzgA2L0';
// VAPID "subject": a contact URL for push services. The public hub page.
const APEXFX_VAPID_SUBJECT = 'https://refayethossain28.github.io/BallrzAPP/hub/';

const MAX_TRADE_AGE_DAYS = 60;

// ── Scoring (mirror of trading-app/src/lib/scoring.ts) ─────────────────────

// Gold and silver plans come from spot charts; Yahoo only has futures, which
// trade above spot and mis-score them. They're left open here and scored by
// the web app with OANDA spot prices (trading-app/src/server/spotCandles.ts).
function isMetal(instrument) {
  return /^(GOLD|SILVER|XAU|XAG)/.test(String(instrument).toUpperCase().replace(/\s/g, ''));
}

function toYahooSymbol(instrument) {
  const cleaned = String(instrument).toUpperCase().replace(/\s/g, '');
  if (isMetal(cleaned)) return null;
  const m = cleaned.match(/^([A-Z]{3})\/?([A-Z]{3})$/);
  if (!m) return null;
  const base = m[1], quote = m[2];
  if (base === 'BTC' || base === 'ETH') return `${base}-${quote}`;
  return `${base}${quote}=X`;
}

async function fetchCandles(symbol, fromUnix) {
  try {
    const url =
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
      `?period1=${fromUnix}&period2=${Math.floor(Date.now() / 1000)}&interval=60m`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (ApexFX journal scoring)' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const r = data && data.chart && data.chart.result && data.chart.result[0];
    const ts = r && r.timestamp;
    const q = r && r.indicators && r.indicators.quote && r.indicators.quote[0];
    if (!ts || !q || !q.high || !q.low) return null;
    const candles = [];
    for (let i = 0; i < ts.length; i++) {
      const high = q.high[i], low = q.low[i];
      if (high != null && low != null) candles.push({ t: ts[i] * 1000, high, low });
    }
    return candles;
  } catch {
    return null;
  }
}

function scoreTrade(trade, candles) {
  const tp = parseFloat(String(trade.takeProfit1).replace(/[,\s]/g, ''));
  const sl = parseFloat(String(trade.stopLoss).replace(/[,\s]/g, ''));
  const opened = Date.parse(trade.createdAt);
  if (!Number.isFinite(tp) || !Number.isFinite(sl) || !Number.isFinite(opened)) return null;
  for (const c of candles) {
    if (c.t < opened) continue;
    const tpHit = trade.verdict === 'BUY' ? c.high >= tp : c.low <= tp;
    const slHit = trade.verdict === 'BUY' ? c.low <= sl : c.high >= sl;
    if (tpHit && slHit) return null; // both inside one candle — ambiguous, leave open
    if (tpHit) return 'tp1';
    if (slHit) return 'sl';
  }
  return null;
}

// Scores a batch, fetching each instrument's candles once.
async function scoreTrades(trades) {
  const bySymbol = new Map();
  const results = [];
  for (const t of trades) {
    const symbol = toYahooSymbol(t.instrument);
    if (!symbol) { results.push({ id: t.id, outcome: null }); continue; }
    if (!bySymbol.has(symbol)) bySymbol.set(symbol, []);
    bySymbol.get(symbol).push(t);
  }
  for (const [symbol, group] of bySymbol) {
    const oldest = Math.min(...group.map((t) => Date.parse(t.createdAt)));
    const from = Math.max(oldest, Date.now() - MAX_TRADE_AGE_DAYS * 86400_000);
    const candles = await fetchCandles(symbol, Math.floor(from / 1000));
    for (const trade of group) {
      results.push({ id: trade.id, outcome: candles ? scoreTrade(trade, candles) : null });
    }
  }
  return results;
}

// ── Pro entitlement (mirror of trading-app/src/server/billing.ts) ──────────

const PRO_STATUSES = new Set(['active', 'trialing', 'past_due']);

async function isPro(db, uid) {
  const snap = await db.collection('apexfx_members').doc(uid).get();
  const m = snap.exists ? snap.data() : {};
  if (m.comp === true) return true;
  // Apple In-App Purchase (iPhone app), cached by the web app from RevenueCat.
  if ((m.appleExpires || 0) > Date.now()) return true;
  return !!m.status && PRO_STATUSES.has(m.status) && (m.periodEnd || 0) > Date.now();
}

// ── Per-user pass ──────────────────────────────────────────────────────────

async function scoreUser(db, uid, canPush) {
  const tradesCol = db.collection('apexfx').doc(uid).collection('trades');
  const snap = await tradesCol.where('outcome', '==', 'open').get();

  const open = [];
  snap.forEach((d) => {
    const t = d.data();
    if (t.verdict !== 'BUY' && t.verdict !== 'SELL') return;
    if (!t.instrument || !t.takeProfit1 || !t.stopLoss || !t.createdAt) return;
    open.push({
      id: d.id, instrument: t.instrument, verdict: t.verdict,
      takeProfit1: t.takeProfit1, stopLoss: t.stopLoss, createdAt: t.createdAt,
    });
  });
  if (!open.length) return 0;

  const settled = (await scoreTrades(open)).filter((r) => r.outcome !== null);
  // Checked once per user, and only when something actually settled.
  const pushThisUser = canPush && settled.length > 0 && await isPro(db, uid).catch(() => false);
  for (const hit of settled) {
    const trade = open.find((t) => t.id === hit.id);
    await tradesCol.doc(hit.id).update({
      outcome: hit.outcome,
      scoredAt: new Date().toISOString(),
      scoredBy: 'auto',
    });
    if (pushThisUser) await notifyUser(db, uid, trade, hit.outcome);
  }
  return settled.length;
}

async function notifyUser(db, uid, trade, outcome) {
  const subsSnap = await db.collection('apexfx').doc(uid).collection('pushSubs').get();
  if (subsSnap.empty) return;

  const payload = JSON.stringify(
    outcome === 'tp1'
      ? {
          title: `🎯 ${trade.instrument} hit Take Profit 1`,
          body: `Your ${trade.verdict} call reached ${trade.takeProfit1}. Marked as a win on your scoreboard.`,
          url: '/journal',
          tag: `trade-${trade.instrument}`,
        }
      : {
          title: `🛑 ${trade.instrument} hit Stop Loss`,
          body: `Your ${trade.verdict} call stopped out at ${trade.stopLoss}. Marked on your scoreboard.`,
          url: '/journal',
          tag: `trade-${trade.instrument}`,
        },
  );

  for (const subDoc of subsSnap.docs) {
    const sub = subDoc.data();
    if (!sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) continue;
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
        payload,
      );
    } catch (err) {
      const status = err && err.statusCode;
      if (status === 404 || status === 410) {
        await subDoc.ref.delete().catch(() => {}); // subscription expired
      }
    }
  }
}

// ── Public plan record + result-video alerts for the owner ────────────────
//
// Scores open plans in apexfx_signals (the public record the web app writes,
// trading-app/src/server/signals.ts, which also scores them when its pages
// are visited) so results land within minutes, then tells the OWNER's
// devices that a result video can be made (/trading/videos). The owner's uid
// is saved in apexfx_trading/videos by that page; until it has been opened
// once, nobody is notified. Wins and losses alike.

async function scorePublicPlans(db) {
  const snap = await db.collection('apexfx_signals').where('outcome', '==', 'open').limit(300).get();
  if (snap.empty) return 0;
  const maxAge = MAX_TRADE_AGE_DAYS * 86400_000;
  const live = [];
  const now = new Date().toISOString();
  const writer = db.bulkWriter();
  snap.forEach((d) => {
    const t = d.data();
    if (t.verdict !== 'BUY' && t.verdict !== 'SELL') return;
    if (Date.now() - Date.parse(t.createdAt) > maxAge) {
      writer.update(d.ref, { outcome: 'expired', scoredAt: now });
      return;
    }
    if (!t.instrument || !t.takeProfit1 || !t.stopLoss || !t.createdAt) return;
    live.push({
      id: d.id, instrument: t.instrument, verdict: t.verdict,
      takeProfit1: t.takeProfit1, stopLoss: t.stopLoss, createdAt: t.createdAt,
    });
  });
  let settled = 0;
  if (live.length) {
    for (const r of await scoreTrades(live)) {
      if (!r.outcome) continue;
      writer.update(db.collection('apexfx_signals').doc(r.id), { outcome: r.outcome, scoredAt: now });
      settled++;
    }
  }
  await writer.close();
  return settled;
}

async function notifyOwnerOfResults(db) {
  const ref = db.collection('apexfx_trading').doc('videos');
  const cfg = (await ref.get()).data() || {};
  if (!cfg.ownerUid) return;
  if (!cfg.notifiedThrough) {
    // First run: start from now, so the backlog doesn't arrive as alerts.
    await ref.set({ notifiedThrough: new Date().toISOString() }, { merge: true });
    return;
  }
  const snap = await db.collection('apexfx_signals')
    .where('scoredAt', '>', cfg.notifiedThrough).orderBy('scoredAt').limit(25).get();
  if (snap.empty) return;
  let through = cfg.notifiedThrough;
  const results = [];
  snap.forEach((d) => {
    const t = d.data();
    if (t.scoredAt > through) through = t.scoredAt;
    if (t.outcome === 'tp1' || t.outcome === 'sl') results.push(t);
  });
  await ref.set({ notifiedThrough: through }, { merge: true });
  if (!results.length) return;

  const first = results[0];
  const what = `${first.instrument} ${first.verdict} ${first.outcome === 'tp1' ? 'hit take profit ✅' : 'stopped out ❌'}`;
  const payload = JSON.stringify({
    title: results.length === 1 ? '🎬 New result video ready' : `🎬 ${results.length} new result videos ready`,
    body: results.length === 1
      ? `${what}. Tap to make the TikTok.`
      : `${what}, and ${results.length - 1} more. Tap to make the TikToks.`,
    url: '/trading/videos',
    tag: 'apexfx-result-videos',
  });
  await pushToOwner(db, cfg.ownerUid, payload);
}

async function pushToOwner(db, uid, payload) {
  const subsSnap = await db.collection('apexfx').doc(uid).collection('pushSubs').get();
  for (const subDoc of subsSnap.docs) {
    const sub = subDoc.data();
    if (!sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) continue;
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
        payload,
      );
    } catch (err) {
      const status = err && err.statusCode;
      if (status === 404 || status === 410) await subDoc.ref.delete().catch(() => {});
    }
  }
}

// The daily diary's voice is made by functions-voice/, which marks the entry
// notify: true when it's ready. Tell the owner once, then clear the mark.
async function notifyOwnerOfDiary(db) {
  const cfg = (await db.collection('apexfx_trading').doc('videos').get()).data() || {};
  if (!cfg.ownerUid) return;
  const snap = await db.collection('apexfx_diary').where('notify', '==', true).limit(5).get();
  for (const d of snap.docs) {
    await d.ref.update({ notify: false });
    const s = d.data().stats || {};
    const change = Number(s.balance) - Number(s.startBalance);
    const sign = change > 0 ? '+' : change < 0 ? '−' : '';
    const amount = Math.abs(change).toLocaleString('en-GB', { maximumFractionDigits: 0 });
    await pushToOwner(db, cfg.ownerUid, JSON.stringify({
      title: `🎬 Day ${s.day} video ready`,
      body: `Demo account ${sign}${s.currency === 'GBP' ? '£' : ''}${amount}${s.currency === 'GBP' ? '' : ' ' + (s.currency || '')} since day 1. Tap to make today’s TikTok.`,
      url: '/trading/videos',
      tag: 'apexfx-diary',
    }));
  }
}

// ── Autopilot tick ───────────────────────────────────────────────────────
//
// When the owner has switched the autopilot on (trading-app/src/server/
// autopilot.ts), ask the web app to analyse the next batch of charts. The
// app does the work; this only knocks, with the key the app saved.

const APEXFX_APP_URL = 'https://apexfx--apexvip-1b4a9.us-central1.hosted.app';

async function autopilotTick(db) {
  const cfg = (await db.collection('apexfx_trading').doc('autopilot').get()).data() || {};
  if (!cfg.enabled || !cfg.tickKey) return null;
  const res = await fetch(`${APEXFX_APP_URL}/api/autopilot/tick`, {
    method: 'POST',
    headers: { 'x-apexfx-tick': cfg.tickKey },
    signal: AbortSignal.timeout(80_000),
  });
  return res.json().catch(() => ({ status: res.status }));
}

exports.apexfxScoreTrades = onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'us-central1',
    secrets: [APEXFX_VAPID_PRIVATE_KEY],
    timeoutSeconds: 240,
    memory: '256MiB',
  },
  async () => {
    const db = admin.firestore();

    let canPush = false;
    try {
      webpush.setVapidDetails(APEXFX_VAPID_SUBJECT, APEXFX_VAPID_PUBLIC_KEY,
        APEXFX_VAPID_PRIVATE_KEY.value().trim());
      canPush = true;
    } catch (err) {
      logger.error('apexfxScoreTrades: invalid VAPID key — scoring without pushes', err.message);
    }

    // listDocuments() surfaces virtual parents too, so users whose only data
    // lives in subcollections are still found.
    const userRefs = await db.collection('apexfx').listDocuments();
    let settled = 0;
    for (const ref of userRefs) {
      try {
        settled += await scoreUser(db, ref.id, canPush);
      } catch (err) {
        logger.error('apexfxScoreTrades user failed', { uid: ref.id, err: err.message });
      }
    }
    if (settled) logger.info('apexfxScoreTrades settled', { settled, users: userRefs.length });

    try {
      const plans = await scorePublicPlans(db);
      if (plans) logger.info('apexfxScoreTrades public plans settled', { plans });
      if (canPush) await notifyOwnerOfResults(db);
      if (canPush) await notifyOwnerOfDiary(db);
    } catch (err) {
      logger.warn('apexfxScoreTrades public plans failed', err.message);
    }

    try {
      const tick = await autopilotTick(db);
      if (tick && tick.ran) logger.info('apexfx autopilot', { scanned: tick.scanned });
    } catch (err) {
      logger.warn('apexfx autopilot tick failed', err.message);
    }

    // Sweep the shared Claude-verdict cache (trading-app/src/server/aiCache.ts):
    // entries are only served for 10 minutes; drop anything over an hour old.
    try {
      const old = await db.collection('apexfx_ai_cache')
        .where('createdAt', '<', Date.now() - 60 * 60 * 1000).limit(400).get();
      if (!old.empty) {
        const batch = db.batch();
        old.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch (err) {
      logger.warn('apexfxScoreTrades cache sweep failed', err.message);
    }
  },
);

// Exported for a local sanity check only — not a Cloud Function (no trigger).
module.exports._scoring = { toYahooSymbol, scoreTrade };
