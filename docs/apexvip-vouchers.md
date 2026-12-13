# ApexVIP vouchers

Codes the operations team gives people for money off a journey. There's no
built-in code any more: the old `APEX20` code was written into the app where
anyone could read it. Every code now comes from the admin console and is
checked by the server.

## Giving someone a voucher

1. Admin console → **Vouchers** → **+ Create vouchers**.
2. Choose **% off** or **£ off** and the amount.
3. **How many codes**: 1 for a single code (you can type your own, e.g.
   `WELCOME10`, or leave it blank for a random `VIP-XXXX-XXXX`), or up to
   200 random codes at once for a list of people.
4. **Each code works for**: 1 booking (single use) up to 100, or unlimited.
5. Optional expiry date, and whether each person may use it only once
   (on by default).
6. **Create**, then **Share** each code. The message includes a link
   (`https://apexvip.uk/apexvip-client.html?voucher=CODE`) that saves the code
   and applies it at checkout. **Copy all codes and links** gives one line per
   code for a batch.

Each code in the list shows its uses, expiry and note. **Who used it** lists
the client, booking and amount for each use. **Pause** stops a code working
until you resume it. **Delete** is offered only for codes nobody has used.

## How it works

- **Client:** the voucher box on the booking summary (or the share link) asks
  the `checkVoucher` callable. Codes need a signed-in account. A percentage
  rounds to the nearest pound. A £ amount never exceeds the fare. If the
  voucher covers the whole fare, no card is asked for.
- **Server:** `onBookingCreated` counts the use in a transaction
  (`vouchers/{CODE}/redemptions/{client}_{booking}`) and checks the booking's
  discount against the voucher (£1 rounding allowed). A convoy counts once.
  A booking whose code was used up meanwhile, or that takes more off than
  allowed, is flagged **Review** and not dispatched.
- **Cancellation:** a cancelled booking gives the use back. A convoy gives it
  back once every van is cancelled. The redemption row stays, marked released.
- **Money:** the card is held for the discounted fare. Drivers are still paid
  on the full fare, so the discount comes out of ApexVIP's share. A booking a
  voucher covers in full reads **Covered by voucher**.
- **Rules:** only admins can read or create vouchers; clients can't list
  them. Only Cloud Functions count uses (`used`, the redemptions) or mark a
  booking `voucherVerified`. A client can't change a booking's `voucherCode`
  after it's made.

Code: `functions/src/vouchers.ts`, `functions/src/logic.ts` (voucher maths),
`apexvip-admin.html` (Vouchers screen), `apexvip-client.html` (voucher box).
Tests: `functions/src/logic.test.ts`, `functions/test/rules.test.mjs`,
`npm run test:emulator:voucher` (from `functions/`).
