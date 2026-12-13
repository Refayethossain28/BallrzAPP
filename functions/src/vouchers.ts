/**
 * Vouchers: codes the operations team creates in the admin console and gives
 * to people for money off a booking.
 *
 *   vouchers/{CODE}                       kind, value, maxUses, used, expires,
 *                                         active, oncePerClient, note
 *   vouchers/{CODE}/redemptions/{party}   one row per booking (a convoy counts
 *                                         once), written only here
 *
 * The client checks a code with checkVoucher and prices the booking with it;
 * onBookingCreated then counts the use and checks the discount
 * (redeemBookingVoucher). A booking cancelled before it runs gives the use
 * back (releaseBookingVoucher).
 */
import * as admin from 'firebase-admin';
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Booking } from './types.js';
import {
  normalizeVoucherCode, validVoucherCode, londonToday, voucherProblem, voucherMessage,
  voucherLabel, voucherFareProblem, round2, type VoucherDoc,
} from './logic.js';

/** A client's earlier, still-counted use of a voucher (released uses don't count). */
async function usedBefore(
  q: admin.firestore.Query, get: (q: admin.firestore.Query) => Promise<admin.firestore.QuerySnapshot>, exceptId = '',
): Promise<boolean> {
  const snap = await get(q.limit(20));
  return snap.docs.some((d) => d.id !== exceptId && (d.data() as { released?: boolean }).released !== true);
}

/** The id of a booking's redemption row: one per client per party. */
export function voucherPartyKey(bookingId: string, b: Booking): string {
  const party = String(b.convoyId || b.ref || bookingId);
  return `${String(b.clientId || 'anon')}_${party}`.replace(/[/\s]/g, '_').slice(0, 200);
}

/**
 * checkVoucher({ code }) → whether a signed-in client may use a code, and
 * what it gives. Nothing is reserved: the use is counted when the booking is
 * made.
 */
export const checkVoucher = onCall({ region: 'us-central1' }, async (request: CallableRequest<{ code?: string }>) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to use a voucher');
  const code = normalizeVoucherCode((request.data || {}).code);
  if (!validVoucherCode(code)) return { ok: false, code, message: voucherMessage('not_found') };
  const ref = admin.firestore().doc(`vouchers/${code}`);
  const snap = await ref.get();
  const v = snap.exists ? (snap.data() as VoucherDoc) : null;
  const problem = voucherProblem(v, londonToday());
  if (problem || !v) return { ok: false, code, message: voucherMessage(problem) };
  if (v.oncePerClient !== false) {
    const q = ref.collection('redemptions').where('clientId', '==', request.auth.uid);
    if (await usedBefore(q, (x) => x.get())) return { ok: false, code, message: voucherMessage('already_used') };
  }
  return { ok: true, code, kind: v.kind as 'percent' | 'amount', value: Number(v.value), label: voucherLabel(v) };
});

/** The vans of a booking's party (just the booking, outside a convoy). The
 *  client writes every van in one batch, so all are present by now. */
async function partyOf(bookingId: string, b: Booking): Promise<Array<{ id: string; b: Booking }>> {
  if (!b.convoyId) return [{ id: bookingId, b }];
  const snap = await admin.firestore().collection('bookings').where('convoyId', '==', String(b.convoyId)).get();
  const vans = snap.docs.map((d) => ({ id: d.id, b: d.data() as Booking })).filter((x) => x.b.clientId === b.clientId);
  return vans.length ? vans : [{ id: bookingId, b }];
}

/**
 * Count a booking's voucher use and check its fare against the voucher, in a
 * transaction so two bookings can't both take a code's last use. A convoy is
 * counted once, however many vans it has. Safe to re-run: a party already
 * counted is only re-checked. Returns '' when the voucher holds, or the problem.
 */
export async function redeemBookingVoucher(bookingId: string, b: Booking): Promise<string> {
  const code = normalizeVoucherCode(b.voucherCode);
  if (!validVoucherCode(code)) return `voucher code "${String(b.voucherCode || '').slice(0, 30)}" is not valid`;
  const db = admin.firestore();
  const vRef = db.doc(`vouchers/${code}`);
  const key = voucherPartyKey(bookingId, b);
  const rRef = vRef.collection('redemptions').doc(key);
  const vans = await partyOf(bookingId, b);
  const party = {
    base: round2(vans.reduce((s, x) => s + (Number(x.b.baseFare) || Number(x.b.price) || 0), 0)),
    discount: round2(vans.reduce((s, x) => s + Math.max(0, Number(x.b.discount) || 0), 0)),
    price: round2(vans.reduce((s, x) => s + (Number(x.b.price) || 0), 0)),
  };
  return db.runTransaction(async (tx) => {
    const [vSnap, rSnap] = await Promise.all([tx.get(vRef), tx.get(rRef)]);
    const v = vSnap.exists ? (vSnap.data() as VoucherDoc) : null;
    if (!v) return `voucher ${code} does not exist`;
    const counted = rSnap.exists && (rSnap.data() as { released?: boolean }).released !== true;
    if (!counted) {
      const problem = voucherProblem(v, londonToday());
      if (problem) return `voucher ${code}: ${voucherMessage(problem).toLowerCase()}`;
      if (v.oncePerClient !== false) {
        const q = vRef.collection('redemptions').where('clientId', '==', String(b.clientId || ''));
        if (await usedBefore(q, (x) => tx.get(x), key)) return `voucher ${code} was already used by this client`;
      }
    }
    const fare = voucherFareProblem(v, party);
    if (fare) return `voucher ${code}: ${fare}`;
    if (!counted) {
      tx.set(rRef, {
        clientId: String(b.clientId || ''),
        clientName: String(b.clientName || ''),
        clientEmail: String(b.clientEmail || ''),
        bookingId, bookingRef: String(b.ref || ''),
        convoyId: b.convoyId ? String(b.convoyId) : null,
        base: party.base, discount: party.discount,
        released: false,
        at: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.update(vRef, { used: admin.firestore.FieldValue.increment(1), lastUsedAt: admin.firestore.FieldValue.serverTimestamp() });
    }
    return '';
  });
}

/**
 * Give a cancelled booking's voucher use back, so the person can book again
 * with it. A convoy gives it back only once every van is cancelled.
 */
export async function releaseBookingVoucher(bookingId: string, b: Booking): Promise<void> {
  const code = normalizeVoucherCode(b.voucherCode);
  if (!validVoucherCode(code) || b.voucherVerified !== true) return;
  const vans = await partyOf(bookingId, b);
  if (vans.some((x) => x.id !== bookingId && x.b.status !== 'cancelled')) return;
  const db = admin.firestore();
  const vRef = db.doc(`vouchers/${code}`);
  const rRef = vRef.collection('redemptions').doc(voucherPartyKey(bookingId, b));
  await db.runTransaction(async (tx) => {
    const [r, v] = await Promise.all([tx.get(rRef), tx.get(vRef)]);
    if (!r.exists || (r.data() as { released?: boolean }).released === true) return;
    tx.update(rRef, { released: true, releasedAt: admin.firestore.FieldValue.serverTimestamp() });
    // The code may have been deleted since; never take the count below zero.
    if (v.exists) tx.update(vRef, { used: Math.max(0, (Number((v.data() as VoucherDoc).used) || 0) - 1) });
  });
}
