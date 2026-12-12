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
| Booking is written | `onBookingCreated` checks the payment at Stripe: it belongs to this client and booking, is live, covers the fare, and backs no other booking. A failed check flags the booking for review instead of dispatching it | stays, or `review` |
| Journey completed | `onBookingWrite` captures the hold. If the hold lapsed, it charges the saved card instead | `captured`, or `capture_failed` |
| Cancelled more than 24h before pickup, or by the ops team | Hold released | `released` / `not_charged` |
| Client cancels inside 24h | Hold kept for the team to decide | `cancel_fee_review` |

A convoy's payment sits on the lead van and covers every van. Cancelling the
lead van alone goes to `cancel_fee_review` rather than releasing the whole
party's hold.

In the admin console, each booking shows its payment state. Stripe bookings
get **Release hold**, **Charge 50% late-cancellation fee** and **Refund**
buttons where they apply. These call `manageBookingPayment`, which only admins
can use.

A failed or declined card never confirms a booking. The client sees why and
can try another card or choose Pay on arrival.

## Switching it on

1. **Stripe account in live mode.** Complete business verification in the
   Stripe Dashboard.
2. **Secret key** (server). If the key stored for payouts is not the live key,
   replace it: `firebase functions:secrets:set STRIPE_SECRET_KEY` and paste the
   `sk_live_…` key. Merging to `main` redeploys the functions.
3. **Publishable key** (app). Put the `pk_live_…` key in
   `PAYMENTS.stripePublishableKey` in `apexvip-client.html`. It is public by
   design. Until it is set, the payment screen says card payments are being set
   up and offers Pay on arrival.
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
