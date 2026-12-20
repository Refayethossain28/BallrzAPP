# Stripe booking payments

Booking fares are taken through Stripe, in the same Stripe balance the
chauffeur payouts (Stripe Connect) and Velvet memberships already use. Square
is still in the code but switched off (`PAYMENTS.provider` in
`apexvip-client.html`).

## How a fare moves

| When | What happens | Booking `paymentStatus` |
|---|---|---|
| Client books, journey within 5 days | Card is held for the fare (manual capture) and saved for later use | `authorized` |
| Client books, journey further ahead | Card is saved; nothing is held yet, because holds expire after about 7 days | `card_saved` |
| 48 hours before a saved-card journey | `authorizeSavedCards` (hourly) holds the fare | `authorized`, or `auth_failed` with the client and ops emailed |
| Booking is written | `onBookingCreated` checks the payment at Stripe: it belongs to this client and booking, is for this pickup date and time, is live, covers the fare (after the ApexCoin in the wallet ledger), and backs no other booking. A failed check flags the booking for review instead of dispatching it. If Stripe can't be reached, the check is retried every hour | stays, `review`, or `unverified` until rechecked |
| Journey completed | `onBookingWrite` captures the hold. If the hold lapsed, it charges the saved card instead | `captured`, or `capture_failed` |
| Cancelled more than 24h before pickup, or from the admin console | Hold released | `released` / `not_charged` |
| Client cancels inside 24h | Hold kept for the team to decide | `cancel_fee_review` |

The server decides the payment mode (hold now, or save the card) from the
pickup date, and it measures the 24 hours from the pickup time fixed at
checkout. Moving the pickup later does not move the cancellation window.

A convoy's payment sits on the lead van and covers every van. The other vans
show `covered_by_lead` once the server has checked that the lead van's payment
covers the whole party (otherwise they stay `pending`). On completion the
lead van's hold is captured for the vans that ran; cancelled vans are not
charged. Cancelling any van of a convoy goes to `cancel_fee_review`.

In the admin console, each booking shows its payment state. Stripe bookings
get these buttons where they apply. They call `manageBookingPayment`, which only
admins can use, and every click is its own idempotent Stripe request.

- **Collect fare**: for a held card (**Card held**), a saved card (**Card
  saved**), a failed charge, a declined card, a late-cancellation decision, a
  review or an unverified payment. Takes the hold, or charges the saved card.
  You can enter a lower amount. On a held or saved card it charges the client
  straight away instead of waiting for the driver to complete the trip; the
  console warns you first. Completing the trip afterwards doesn't charge the
  card again, and the driver is still paid from that charge.
- **Release hold**: lets the card go. On a booking that is still live, the
  journey is then not charged by card, and the console warns you.
- **Charge 50% late-cancellation fee**: for a client cancellation inside 24
  hours.
- **Refund**: full or partial, for anything already charged.

Cancelling from the admin console marks the cancellation as the team's, so it
never takes a late fee. Clients can't set that marker themselves.

**Pay on arrival is switched off.** Clients pay by card (or ApexCoin / a
voucher that covers the whole fare). A client booking that names no card
payment and still owes something is flagged for review and not dispatched
(`onBookingCreated`) — so an old copy of the app can't create a cash trip.
Bookings the team makes in the admin console or WhatsApp desk are exempt.

A failed or declined card never confirms a booking. The client sees why and
can try another card. If the card step succeeds but
the booking can't be saved (for example, the connection drops), the Pay button
becomes **Finish booking**. It saves the booking with the same card
authorisation, so the client is never charged twice. The pay buttons are locked
while a payment is in progress.

If the client asked to use ApexCoin but the wallet couldn't apply it, the client
is told what's still owed. The booking goes to `review` and isn't dispatched
until the team clears it, for example with **Collect fare** for the balance.

## Repeat journeys

On the review screen a client can switch on **Repeat this journey** (every
week, every weekday or every month). The schedule is saved as
`recurring_bookings/{first booking id}` once the first journey is booked and
paid by card. A journey paid in full with ApexCoin or a voucher can't repeat,
and the client is told so. Group bookings with more than one vehicle can't
repeat.

`bookRepeatJourneys` runs every hour. For each active schedule it:

1. Checks the first journey: it must belong to the same client, be paid by
   card and checked by the server (`paymentVerified`), not be cancelled or
   under review, and have a fixed date and time. If it can't repeat, the
   schedule stops with the reason. While the first journey's payment is still
   being checked, it waits.
2. Works out the next date after the last one booked (never before the first
   journey). Dates already gone by are skipped, not booked late.
3. 72 hours before that pickup, holds the first journey's fare on the same
   saved card (off-session, manual capture). The fare is the same each time;
   a voucher used on the first journey isn't repeated.
4. Writes the booking (`repeat_{schedule}_{date}`, reference
   `APX-1234-YYMMDD`, `repeatOf` set) carrying that hold. `onBookingCreated`
   then checks and dispatches it like any card booking, and the client gets a
   push notification.

If the card is declined, that date is skipped, and the client and the ops
inbox are emailed. A second decline in a row stops the series. If the rate
card has changed so the fare is outside the allowed range, the series stops
and the client is asked to book again.

Each repeat is an ordinary booking: the client can cancel it in Trips (free up
to 24 hours before), and the team manages its payment in the admin console as
usual. In Trips, **Repeating** lists the active schedules with the next date
and a **Stop** button. A client can only stop a schedule. Only the server
moves it on (`firestore.rules`), so a stopped series stays stopped.

Tested in `functions/test/repeat.emulator.mjs` (`npm run test:emulator:repeat`)
against a fake Stripe.

## Gift cards

Profile → Gift a journey sells a gift card for £25 to £1,000 (whole pounds).

1. `createGiftCheckout({ amount, idempotencyKey })` opens an ordinary card
   payment (captured at once, metadata `kind: apexvip_gift`) and records
   `gifts/{paymentIntentId}` as `pending` for the buyer.
2. The app shows its own card form and confirms the payment.
3. `issueGiftVoucher({ intentId })` checks the payment at Stripe. Only when it
   has succeeded, for this buyer and this amount, does it create
   `vouchers/GIFT-XXXX-XXXX`: an amount voucher worth what was paid, single use,
   valid for two years. The gift is marked `issued` with the code, and the
   buyer is emailed it if SendGrid is set up.
4. `issuePendingGifts` (hourly) does step 3 for anyone who closed the app
   straight after paying. A gift is issued once, whichever gets there first. A
   cancelled payment marks the gift `failed`; an unpaid checkout is dropped
   after 30 days.

The recipient uses the code like any voucher (or opens
`https://apexvip.uk/apexvip-client.html?voucher=CODE`). If the journey costs
less than the gift, the difference isn't kept; if more, they pay the rest.
A gift payment can never back a booking: booking checks require
`kind: apexvip_booking`.

The buyer can read their own `gifts/` documents; nobody writes them from an app.
To refund a gift, refund the payment in the Stripe dashboard and pause its code
under Vouchers in the ops console. Ask your accountant how to treat VAT on gift
cards (they are usually multi-purpose vouchers, with VAT due when redeemed).

## Switching it on

1. **Stripe account in live mode.** Complete business verification in the
   Stripe Dashboard.
2. **Secret key** (server). If the key stored for payouts is not the live key,
   replace it: `firebase functions:secrets:set STRIPE_SECRET_KEY` and paste the
   `sk_live_…` key. Merging to `main` redeploys the functions.
3. **Publishable key** (app). Done: the live `pk_live_…` key is in
   `PAYMENTS.stripePublishableKey` in `apexvip-client.html`. It is public by
   design. The app checks it against the server's key mode: while the server
   still has a test secret key (or none), the payment screen says card payments
   are being set up, rather than a form that can't load.
4. **Apple Pay** (optional, web). Dashboard → Settings → Payment method
   domains → add `apexvip.uk`. Download the domain-association file Stripe
   provides and commit it as
   `.well-known/apple-developer-merchantid-domain-association`; the Pages
   deploy publishes it. Google Pay needs no setup. In the iPhone app shell,
   Apple Pay may not appear (iOS limits it inside embedded web views); cards
   work there as normal.
5. **Test** with a `pk_test_…` / `sk_test_…` pair first: book with card
   `4242 4242 4242 4242`, complete the journey in the admin console, and check
   the payment shows as captured in the Stripe Dashboard. Then refund it from
   the admin console.

No webhook is needed: payments are card-only and confirmed in the app, and
the server checks every payment directly at Stripe.

## Turning Square back on

Set `PAYMENTS.provider` to `'square'`. Before that, deploy the backend with
`SQUARE_ENV=production` and `SQUARE_LOCATION_ID` set (the deploy pipeline does
not set them today, so Square charges go to its test system).
