# ApexVIP — Driver Payouts (Stripe Connect)

How drivers get their share. Clients pay by card through Stripe (see
`docs/apexvip-stripe-payments.md`); drivers are paid through **Stripe Connect
Express** accounts they set up themselves in the driver app.

## Flow

```
driver sets up payouts (Stripe Express: identity + bank)   ← createDriverPayoutAccount
        │   Stripe sends them back to the app with ?payout=done
        │
trip completes → booking.status = 'completed'               (onBookingWrite)
        │   card hold captured
        │   driver_payouts/{bookingId} = { driverId, amount: driver's share, status: 'owed' }
        │
card trip, auto-pay on → transfer from THAT trip's charge   ← autoPayTrip
        │   (source_transaction) → row 'paid', paidBy: 'auto'
        │
anything left owed → admin presses "Pay out"                ← payoutDriver
        │   each card trip from its own charge; the rest in one
        │   transfer from the Stripe balance
driver's Stripe account → their bank on Stripe's payout schedule
```

## Who gets paid what, from where

| Trip | Paid how |
|---|---|
| Card trip (Stripe), driver set up | **Automatically when the trip ends**, from that trip's own card charge. Works even while the charge is still settling — the money reaches the driver when the charge does. |
| Convoy van | From the lead van's charge (the lead pays for the whole party). A van that finishes before the lead is paid once the lead's payment is taken. |
| Driver's share bigger than what the card paid (e.g. mostly ApexCoin) | Waits for **Pay out**, then from the Stripe balance. |
| Team-made bookings (admin console, WhatsApp desk), Square, voucher-covered, ApexCoin cash-outs | Wait for **Pay out**, then from the Stripe balance. |
| Driver hasn't finished Stripe setup | Waits; the admin list says so. Pay out re-checks Stripe, so it works as soon as they finish. |

The share is the driver's percentage of the fare before any voucher
(`driverEarning`: 80% under the commission model). A London Congestion Charge
in the fare (`congestionCharge` on the booking) isn't split: the driver pays it,
so they get all of it on top of their percentage of the rest. It's capped at
£30 and at the fare, because the client writes it. The reason a trip is waiting
is saved on its row (`autoPayNote`) and shown on the admin Payouts screen.

## Pieces

| Piece | Where |
|---|---|
| `createDriverPayoutAccount` (callable, driver) | creates/reuses a Stripe Express account, returns a hosted onboarding link. An account made in mock mode (`acct_mock_…`) is replaced with a real one. |
| `getDriverPayoutStatus` (callable, driver) | checks the account with Stripe; saves `status`, `detailsSubmitted`, `payoutsEnabled`, `transfersActive` on `drivers/{uid}.payout` |
| `autoPayTrip` (in `onBookingWrite`) | on completion: claims the row, transfers the share from the trip's charge, marks it paid; anything else leaves it owed with the reason |
| `payoutDriver` (callable, **admin**) | settles everything a driver is owed: per-trip transfers from charges, the rest in one balance transfer; returns the breakdown |
| `settings/business.autoDriverPayouts` | on unless set to `false` — the **Automatic payouts** switch on the admin Payouts screen |
| Driver app | Profile → **Set up payouts** opens Stripe in the same tab (a popup after a network call is blocked on iPhone); on return (`?payout=done`) the app checks the status and says what's left; `?payout=refresh` opens a fresh link. The status is also re-checked when the app comes back to the front. |
| Admin app | **Payouts**: the Automatic payouts switch, owed balance per driver with their Stripe state and why trips are waiting, and **Pay out** |
| `driver_payouts/{id}` | `{ driverId, bookingRef, amount, currency, status: owed\|settling\|paid, transferId, sourceCharge, paidBy: auto\|admin, autoPayNote, paidAt }` |

## Never paying twice
- A row is claimed (`owed → settling`) in a transaction before any money moves,
  so automatic payout and an admin's Pay out can't both send it.
- Every per-trip transfer carries `transfer_group: apexvip_{bookingId of the charge}`
  and `metadata.bookingId`. Before sending, the server lists that group: if the
  trip already has a transfer (say Stripe's answer was lost), it is recorded,
  not sent again. The group also tells how much of a convoy's charge is left.
- Transfers use idempotency keys (`apexvip_trip_{bookingId}`; balance transfers
  a hash of the rows). A set Stripe refused (e.g. the balance was short) gets a
  fresh key next time (`balanceTries`), since Stripe replays a refusal for a day.
- If Stripe's answer isn't known (network error, outage), the row goes back to
  owed; the next attempt finds the transfer if it was made.
- If a function is stopped part-way, the row is left `settling`. After 15
  minutes the hourly job (and any Pay out for that driver) asks Stripe whether
  the money went — by the trip's `transferGroup`, or the balance transfer's
  `metadata.settlementId` — and records it as paid, or makes it owed again.

## Security
- `drivers/{uid}.payout` is **admin/Functions-only** — a driver can't fake `payoutsEnabled`.
- `driver_payouts` — a driver may read their own entries; only admins/Functions write.
- `payoutDriver` requires `users/{uid}.role == 'admin'`.

## Setup
1. **Stripe Dashboard → Connect → Get started** (live mode): choose
   *Platform/marketplace*, Express accounts, and complete the platform profile
   and branding. Until Connect is enabled, `createDriverPayoutAccount` fails.
2. The restricted key in `STRIPE_SECRET_KEY` needs **Write** on Transfers and
   Connect → Accounts / Account Links (as well as the payment permissions).
3. **Settings → Payouts** (your own bank payouts): set a **weekly** or
   **manual** schedule so a float stays in the Stripe balance for Pay out of
   cash, Square and voucher trips. Per-trip card payouts don't depend on it.
4. Optional `PAYOUT_RETURN_URL` in `functions/.env` (default
   `https://apexvip.uk/apexvip-driver.html`).

**No key set?** Everything runs in a **mock mode** (fake account id, no link,
`payoutDriver` just marks entries paid, no automatic payouts) — flagged
`mock: true` in responses.

## Testing
`npm run test:emulator:payout` (in `functions/`) runs real trips through the
booking triggers and payout callables against a small fake Stripe API on
127.0.0.1 (`STRIPE_TEST_API`, honoured only inside the Functions emulator).

## Cash trips
Pay on arrival is switched off for clients, so new client trips are card (or
fully covered by ApexCoin / a voucher). Bookings the team makes in the admin
console or WhatsApp desk still have no card payment: their driver's share waits
for Pay out and comes from the Stripe balance. If a chauffeur collected cash on
one, don't pay it out as well.
