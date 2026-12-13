# Driver accounts

Drivers can't sign themselves up. The security rules only treat an account as
a driver once `users/{uid}.role` is `'driver'`, and only an admin can set that.
The team adds each chauffeur from the admin console.

## Adding a driver

Admin console → **Drivers** → **+ Add Driver**: full name, email (what they
sign in with), and optionally phone, vehicle and number plate.

`createDriverAccount` (callable, admin only) then:

1. Makes a Firebase Auth sign-in for the email, with no password yet.
2. Writes `users/{uid}`: `role: 'driver'`, name, email, phone, vehicle, reg,
   `market: 'london'`, `driverSince`, `addedBy`.
3. Writes `drivers/{uid}` (`status: 'offline'`), so they show in the Drivers
   list straight away, and puts the `driver` claim on the sign-in (see
   *Document uploads* below).
4. Makes a link for them to choose a password, which then leads back to the
   driver app. The link works for **one hour**.
5. Emails them the link through SendGrid, when `SENDGRID_API_KEY` is set. If it
   can't, the admin page sends Firebase's own password email instead. Either
   way the admin can also share or copy the link (text, WhatsApp).
6. Writes an `audit_log` entry.

After the hour, the driver opens the driver app, types their email and taps
**Forgot password?**. That's also how any driver resets a forgotten password.

### Emails that already have an account

| The email belongs to | What happens |
| --- | --- |
| a client | Refused, and the admin is asked to confirm. On confirming, the same account also becomes a driver. It keeps its password, bookings and ApexCoin. Nothing is emailed. |
| a sign-in with no profile | Becomes a driver without asking (it was never used as a client). If it has a password, it keeps it. |
| a driver | Their details are updated. If they've never signed in, they get a fresh link, as a new driver does (handy when the last one expired). Otherwise nothing is sent, and the admin can email them a password link. |
| a team admin | Refused. Admin accounts are never changed here. |

The admin only ever sees a password link for a sign-in nobody has used yet
(no password and no Google/Apple sign-in). For an account in use, the email goes to the
owner only.

## After they sign in

- **Payouts:** Profile → Set up payouts (Stripe). See `apexvip-driver-payouts.md`.
- **Going online:** blocked until the team approves their documents and adds an
  in-date vehicle (admin console → Drivers → open the driver).

## Document uploads

Drivers upload their documents and in-car photos to Storage under
`driver-docs/<uid>/…`. `storage.rules` lets only that driver upload there:
- images or PDFs, under 10 MB;
- never replacing or deleting a file;
- only when their sign-in carries the `driver` claim.

Storage rules can't read `users/<uid>.role` without an extra IAM grant (which
the CI deploy can't make), so the claim carries the role:

- `createDriverAccount` sets it.
- `syncDriverAccess` (callable, the signed-in user) copies it from
  `users/<uid>.role`, and removes it if they're no longer a driver. The driver
  app calls it after sign-in when the claim is missing, and once more if an
  upload is refused. That covers drivers added before the claim existed, or
  made by hand in the Firebase console.

Tests: `npm --prefix functions run test:rules:storage`.

## Setup

- Firebase Console → Authentication → Sign-in method: **Email/Password** on.
- Authentication → Settings → **Authorized domains**: add `apexvip.uk`, so the
  password links lead back to the driver app. Without it they still work, but
  stop at "password changed".
- Optional: Authentication → Templates → **Password reset**: set the sender name
  and wording of Firebase's email (used when SendGrid isn't set up, and for
  Forgot password).

## Testing

`npm --prefix functions run test:emulator:drivers` runs the callable against
the Auth and Firestore emulators. It checks:

- only an admin can add a driver;
- a new driver can set a password from the link and sign in;
- a sign-in nobody has used gets a fresh link, and one in use never does;
- adding the same driver again sends nothing;
- a client's account is only converted after confirming;
- an admin account is never changed.
