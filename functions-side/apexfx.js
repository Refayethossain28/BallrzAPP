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
 * entitlement in apexfx_members/{uid} says Pro. A stale cache is re-checked
 * against Stripe here, mirroring trading-app/src/server/billing.ts — keep
 * the two in step.
 *
 * Secrets (set BEFORE deploying — a missing secret fails the whole
 * side-apps deploy):
 *   APEXFX_VAPID_PRIVATE_KEY — private half of the web-push keypair whose
 *   public half is APEXFX_VAPID_PUBLIC_KEY below (and VAPID_PUBLIC_KEY in
 *   trading-app/apphosting.yaml).
 *   APEXFX_STRIPE_SECRET_KEY — the Stripe secret key ApexFX Pro bills with.
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const webpush = require('web-push');
const Stripe = require('stripe');
if (!admin.apps.length) admin.initializeApp();

const APEXFX_VAPID_PRIVATE_KEY = defineSecret('APEXFX_VAPID_PRIVATE_KEY');
const APEXFX_STRIPE_SECRET_KEY = defineSecret('APEXFX_STRIPE_SECRET_KEY');
const APEXFX_VAPID_PUBLIC_KEY =
  'BAE3maqNLtwgIOPP-s1v1zz7YQlLrG4OFc4KZwfVW2hfjnBeolv7TYdFQRmwGBbajACtMAegZcQT_5hSWzgA2L0';
// VAPID "subject": a contact URL for push services. The public hub page.
const APEXFX_VAPID_SUBJECT = 'https://refayethossain28.github.io/BallrzAPP/hub/';

const MAX_TRADE_AGE_DAYS = 60;

// ── Scoring (mirror of trading-app/src/lib/scoring.ts) ─────────────────────

function toYahooSymbol(instrument) {
  const cleaned = String(instrument).toUpperCase().replace(/\s/g, '');
  const m = cleaned.match(/^([A-Z]{3})\/?([A-Z]{3})$/);
  if (!m) return null;
  const base = m[1], quote = m[2];
  if (base === 'XAU') return 'GC=F'; // gold futures — closest keyless proxy
  if (base === 'XAG') return 'SI=F';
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
const ENTITLEMENT_CACHE_MS = 10 * 60 * 1000;

let _stripe = null;
function stripeClient() {
  const key = (APEXFX_STRIPE_SECRET_KEY.value() || '').trim();
  if (!key) return null;
  if (!_stripe) _stripe = Stripe(key);
  return _stripe;
}

async function isPro(db, uid) {
  const ref = db.collection('apexfx_members').doc(uid);
  const snap = await ref.get();
  let m = snap.exists ? snap.data() : {};
  const stale = !m.checkedAt || Date.now() - m.checkedAt > ENTITLEMENT_CACHE_MS;
  const s = stripeClient();
  if (m.stripeCustomerId && stale && s) {
    try {
      const list = await s.subscriptions.list({ customer: m.stripeCustomerId, status: 'all', limit: 10 });
      const sub = list.data.find((x) => PRO_STATUSES.has(x.status)) || list.data[0] || null;
      const ends = sub ? sub.items.data.map((i) => i.current_period_end).filter((n) => typeof n === 'number') : [];
      const interval = sub && sub.items.data[0] && sub.items.data[0].price && sub.items.data[0].price.recurring
        ? sub.items.data[0].price.recurring.interval : null;
      m = {
        ...m,
        subscriptionId: sub ? sub.id : null,
        plan: interval === 'year' ? 'yearly' : interval === 'month' ? 'monthly' : null,
        status: sub ? sub.status : null,
        periodEnd: ends.length ? Math.max(...ends) * 1000 : null,
        trialEnd: sub && sub.trial_end ? sub.trial_end * 1000 : null,
        cancelAtPeriodEnd: !!(sub && sub.cancel_at_period_end),
        checkedAt: Date.now(),
      };
      await ref.set({ ...m, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    } catch (err) {
      logger.warn('apexfx isPro: Stripe refresh failed, using cache', { uid, err: err.message });
    }
  }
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

exports.apexfxScoreTrades = onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'us-central1',
    secrets: [APEXFX_VAPID_PRIVATE_KEY, APEXFX_STRIPE_SECRET_KEY],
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
