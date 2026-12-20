# Corporate account: cost codes, statements and receipts

The app's **Profile → Corporate account** screen is for clients who book for
work. Everything on it is backed by real data; there are no approval
workflows, account managers or invoicing promises on it.

## Cost codes

- **Default cost code.** Saved on the device (`apex_cost_code`) and on the
  account (`users/{uid}.costCode`), so it follows the client to a new phone.
  It is cleaned before saving: printable characters only, single spaces, at
  most 40 characters (`cleanCostCode`, `functions/src/statement.ts`).
- **Every booking carries it.** `buildBookingPayload` writes `costCode` on the
  booking (or `null` when there is none).
- **One trip can differ.** The review screen shows a Cost code row whenever
  the client has a default or has set one for this trip. Changing or clearing
  it there affects that booking only.
- **Repeat journeys copy it** (`REPEAT_COPY_FIELDS`).
- **Ops sees it** on the booking detail in the ops console.

## Statements and receipts

One pure module, `functions/src/statement.ts`, decides what goes on a
statement. The app (through the engine, `apexvip-web/src/engine.ts`) and the
`emailStatement` callable both use it, so the screen and the email agree.

What counts as a charge:

| Booking | On the statement as |
| --- | --- |
| `status: 'completed'` with a price above £0 | the fare, with its stored VAT (or a sixth of the fare when none is stored) |
| `status: 'cancelled'` and `paymentStatus: 'cancel_fee_captured'` | a late cancellation fee of `stripeCapturedMinor`, VAT a sixth |
| anything else (upcoming, free cancellation, released) | nothing |

In the app:

- **Corporate account** shows this month's charges and spend per cost code.
- **Monthly statements** lists each month with charges, newest first, with
  totals, VAT, and spend per cost code.
- **View receipt** on a trip shows that one charge.
- **Email it to me** calls `emailStatement`. **Share** (or **Copy as text**)
  uses the phone's share sheet, with the CSV when the device can share files.
  On the web only, **Print or save as PDF** and **Download spreadsheet (CSV)**
  are offered; neither works inside the iPhone app, so they are hidden there.

Every statement and receipt says it is **not a VAT invoice** and to email
`concierge@apexvip.com` with the references for one.

### `emailStatement` callable

- Input: `{ month: 'YYYY-MM' }` for a statement, or `{ bookingId }` for a
  receipt. Signed-in, non-guest accounts only.
- Sends only to the email the account signs in with (the token's `email`),
  never to an address the caller names. Accounts without one are told to use
  Share.
- A receipt is only for a booking the caller owns that has been charged.
- Plain-text body plus the CSV as an attachment, through SendGrid.
- Limited to 10 a caller per hour.
- Errors the app shows as they are: no email on the account, email not
  switched on (`SENDGRID_API_KEY` unset), nothing charged that month.

Email needs `SENDGRID_API_KEY` set (see `apexvip-firebase-setup.md`). Without
it the app still shows, shares and prints statements; only the email button
reports that email isn't switched on.

## Tests

- Unit: `functions/src/logic.test.ts` (statement lines, months, CSV, text).
- Emulator: `npm run test:emulator:statement` in `functions/` (runs in CI).
  Emails are captured in `email_outbox` when `EMAIL_TEST_OUTBOX=1`, which only
  takes effect in the emulator.
