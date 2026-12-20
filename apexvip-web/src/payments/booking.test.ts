import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBookingPayload, SERVICE_LABELS } from './booking.ts';

const BASE = {
  ref: 'APX-1234', clientId: 'uid1', clientName: 'Alex', clientEmail: 'a@b.c',
  booking: { serviceType: 'hourly', pickup: 'Mayfair' },
  fare: { total: 260, base: 236, discount: 0, vat: 43.33 },
};

test('maps service labels and embeds the fare figures', () => {
  const p = buildBookingPayload(BASE);
  assert.equal(p.serviceLabel, 'By the Hour');
  assert.equal(p.price, 260);
  assert.equal(p.baseFare, 236);
  assert.equal(p.vat, 43.33);
  assert.equal(p.status, 'confirmed');
  assert.equal(p.location, 'london');
});

test('unknown service falls back to Airport Transfer; labels cover all types', () => {
  const p = buildBookingPayload({ ...BASE, booking: { serviceType: 'mystery', pickup: 'X' } });
  assert.equal(p.serviceLabel, 'Airport Transfer');
  for (const k of ['airport', 'hourly', 'day', 'point']) assert.ok(SERVICE_LABELS[k]);
});

test('payment status derives from the Square payment id', () => {
  assert.equal(buildBookingPayload(BASE).paymentStatus, 'pending');
  assert.equal(buildBookingPayload({ ...BASE, squarePaymentId: 'sq_1' }).paymentStatus, 'paid');
});

test('clientPhone rides along for the lifecycle SMS sender', () => {
  assert.equal(buildBookingPayload({ ...BASE, clientPhone: '+447700900123' }).clientPhone, '+447700900123');
  assert.equal(buildBookingPayload(BASE).clientPhone, '');
});

test('PA passenger only rides along in PA mode', () => {
  const pa = { name: 'VIP' };
  assert.equal(buildBookingPayload({ ...BASE, paMode: true, paPassenger: pa }).paPassenger, pa);
  assert.equal(buildBookingPayload({ ...BASE, paMode: false, paPassenger: pa }).paPassenger, null);
});

test('guards: requires clientId and a pickup or airport', () => {
  assert.throws(() => buildBookingPayload({ ...BASE, clientId: '' }));
  assert.throws(() => buildBookingPayload({ ...BASE, booking: { serviceType: 'airport' } }));
  assert.ok(buildBookingPayload({ ...BASE, booking: { serviceType: 'airport', airport: 'Heathrow T5' } }));
});

test('apexRedeemed rides along as a whole, non-negative coin count', () => {
  assert.equal(buildBookingPayload(BASE).apexRedeemed, 0);
  assert.equal(buildBookingPayload({ ...BASE, apexRedeemed: 60 }).apexRedeemed, 60);
  assert.equal(buildBookingPayload({ ...BASE, apexRedeemed: 42.9 }).apexRedeemed, 42);
  assert.equal(buildBookingPayload({ ...BASE, apexRedeemed: -5 }).apexRedeemed, 0);
});

test('Stripe: a hold reads authorized, a saved card reads card_saved, both tag the provider', () => {
  const held = buildBookingPayload({ ...BASE, stripePaymentIntentId: 'pi_1' });
  assert.equal(held.paymentStatus, 'authorized');
  assert.equal(held.paymentProvider, 'stripe');
  assert.equal(held.stripePaymentIntentId, 'pi_1');
  assert.equal(held.stripeSetupIntentId, null);
  const saved = buildBookingPayload({ ...BASE, stripeSetupIntentId: 'seti_1' });
  assert.equal(saved.paymentStatus, 'card_saved');
  assert.equal(saved.paymentProvider, 'stripe');
  assert.equal(saved.stripeSetupIntentId, 'seti_1');
  // A hold wins if both are somehow passed — one booking, one payment.
  const both = buildBookingPayload({ ...BASE, stripePaymentIntentId: 'pi_2', stripeSetupIntentId: 'seti_2' });
  assert.equal(both.stripeSetupIntentId, null);
  assert.equal(buildBookingPayload(BASE).paymentProvider, null);
  assert.equal(buildBookingPayload({ ...BASE, squarePaymentId: 'sq_1' }).paymentProvider, 'square');
});

test('cabin preferences ride along cleaned, or null when none were chosen', () => {
  assert.equal(buildBookingPayload(BASE).cabinPrefs, null);
  assert.deepEqual(buildBookingPayload({ ...BASE, cabinPrefs: { music: 'jazz', convo: 'bogus', temperature: null } }).cabinPrefs, { music: 'jazz' });
});

test('cost code rides along cleaned, or null when there is none', () => {
  assert.equal(buildBookingPayload(BASE).costCode, null);
  assert.equal(buildBookingPayload({ ...BASE, costCode: '  MKTG-26 ' }).costCode, 'MKTG-26');
  assert.equal(buildBookingPayload({ ...BASE, costCode: '   ' }).costCode, null);
});
