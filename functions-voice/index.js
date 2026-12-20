/**
 * ApexFX daily diary voiceover (see trading-app/src/lib/diary.ts).
 *
 * Every 10 minutes:
 *  1. On weekdays from 16:30 New York time (about 9:30pm UK), just before
 *     the nightly rollover widens spreads, if today has
 *     no diary entry yet, ask the web app to take one: POST
 *     /api/diary/snapshot with the autopilot's key. The app reads the OANDA
 *     DEMO account and writes apexfx_diary/{date} with the stats and the
 *     script, voice: 'pending'. (The owner can also retake a day from
 *     /trading/videos, which marks it pending again.)
 *  2. Speak each pending entry's script with Kokoro (tts.js) into
 *     apexfx_diary/{date}/voice/{i}, mark it 'ready' and notify: true.
 *     functions-side/apexfx.js then sends the owner's phone a push.
 *
 * Kept as its own codebase ("apexfx-voice") because onnxruntime and the
 * model make it much bigger than the other functions. No secrets needed.
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp();

const APEXFX_APP_URL = 'https://apexfx--apexvip-1b4a9.us-central1.hosted.app';
// 16:30 New York: the trading day is nearly done, and it's before the 5pm
// rollover (spreads widen from about 16:45, see trading-app/src/lib/
// tradeGuards.ts), so open trades aren't valued at rollover spreads.
const SNAPSHOT_AFTER_NY_MINUTES = 16 * 60 + 30;
const NY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
});

// Due on a weekday from 16:30 New York until that New York day ends in UTC
// (the diary is keyed by UTC date, which rolls over at 19:00/20:00 New York).
function dueForSnapshot(now) {
  const wd = now.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const p = Object.fromEntries(NY.formatToParts(now).map(x => [x.type, x.value]));
  if (`${p.year}-${p.month}-${p.day}` !== now.toISOString().slice(0, 10)) return false;
  return Number(p.hour) * 60 + Number(p.minute) >= SNAPSHOT_AFTER_NY_MINUTES;
}

async function maybeSnapshot(db) {
  const now = new Date();
  if (!dueForSnapshot(now)) return;
  const date = now.toISOString().slice(0, 10);
  if ((await db.collection('apexfx_diary').doc(date).get()).exists) return;
  const cfg = (await db.collection('apexfx_trading').doc('autopilot').get()).data() || {};
  if (!cfg.tickKey) return;
  const res = await fetch(`${APEXFX_APP_URL}/api/diary/snapshot`, {
    method: 'POST',
    headers: { 'x-apexfx-tick': cfg.tickKey },
    signal: AbortSignal.timeout(70_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `snapshot failed (${res.status})`);
  logger.info('apexfx diary snapshot', body);
}

async function voicePending(db) {
  const { speak } = require('./tts');
  const pending = await db.collection('apexfx_diary').where('voice', '==', 'pending').limit(3).get();
  for (const doc of pending.docs) {
    const { lines = [] } = doc.data();
    try {
      const voiceCol = doc.ref.collection('voice');
      const old = await voiceCol.get();
      const batch = db.batch();
      old.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      for (let i = 0; i < lines.length; i++) {
        const { wav, seconds, speed } = await speak(lines[i].text, lines[i].cap);
        await voiceCol.doc(String(i)).set({ i, start: lines[i].start, seconds, speed, wav });
      }
      // Ready only if the script wasn't retaken while this ran.
      await db.runTransaction(async (tx) => {
        const now = (await tx.get(doc.ref)).data() || {};
        if (JSON.stringify(now.lines) !== JSON.stringify(lines)) return;
        tx.update(doc.ref, { voice: 'ready', voiceAt: Date.now(), notify: true });
      });
      logger.info('apexfx diary voice ready', { date: doc.id, lines: lines.length });
    } catch (err) {
      logger.error('apexfx diary voice failed', { date: doc.id, err: err.message });
      await doc.ref.update({ voice: 'failed', voiceError: String(err.message).slice(0, 200) }).catch(() => {});
    }
  }
}

exports.apexfxDiaryVoice = onSchedule(
  {
    schedule: 'every 10 minutes',
    region: 'us-central1',
    memory: '2GiB',
    timeoutSeconds: 300,
    maxInstances: 1,
  },
  async () => {
    const db = admin.firestore();
    try {
      await maybeSnapshot(db);
    } catch (err) {
      logger.warn('apexfx diary snapshot failed', err.message);
    }
    await voicePending(db);
  },
);

module.exports._test = { dueForSnapshot };
