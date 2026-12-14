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

## Jobs you assign

Assigning a driver to a booking (admin console → Dispatch) creates a `jobs`
doc with `status: 'pending'`:

- **Pop-up:** if the driver app is open and no trip is in progress, a 30-second
  pop-up offers the job.
- **Pop-up runs out:** the pop-up closes and nothing changes. This often happens
  because the phone pauses the page in the background. The job stays assigned.
- **Jobs → Upcoming:** lists every assigned job with its date and time.
  - Pending jobs show **Accept** and **Decline**.
  - Accepted jobs show **Start trip** and **Can't make it**.
  - The home screen shows a card when any job is waiting.
- **Decline or Can't make it:** hands the job back. The job becomes `declined`,
  and the booking goes back to `confirmed` with no driver, ready to reassign.
- **Accept:**
  - A job due within two hours, or with no date, starts the trip straight away:
    GPS runs and the client sees the chauffeur on the way.
  - A later job is accepted for later (`acceptedAt`) and starts when the driver
    taps **Start trip** (`startedAt`).
  - Only a started trip is resumed after the app reloads.
- **Open jobs** (Jobs → Available) follow the same rule: claiming one assigns
  the driver, and the trip only starts now if it's due soon.
- **What Available lists.** Each new booking creates `open_jobs/<bookingId>`.
  The job is closed (`status: 'closed'`, with a `closedReason`) when:
  - its booking is assigned, started, completed, cancelled, flagged or deleted
    (`onBookingWrite`);
  - its pickup time is more than 2 hours past, or it has no date and was
    offered over 12 hours ago (`sweepOpenJobs`, every 30 minutes).

  A job a driver has claimed is never touched. The app also hides jobs an
  hour after pickup (a date with no time counts as midday) and lists the rest
  soonest first. Each card shows the day: "Today · 17:00", "Tomorrow", or
  "As soon as possible" when there's no date.
  Tests: `npm --prefix functions run test:emulator:openjobs`, and
  `test:emulator` for the booking trigger.

**Booking statuses the client sees:**

| Status | Set when | Client app | Message sent |
| --- | --- | --- | --- |
| `accepted` | A chauffeur is assigned | "Chauffeur assigned" and the pickup time. No ETA, and the driver's position stays private. | "Your chauffeur is assigned" |
| `en_route` | The driver taps Start trip, or accepts a job that's due now | "Chauffeur en route to you", with live GPS | "Your chauffeur is on the way" |
| `arrived` | The driver taps I Have Arrived | "Chauffeur arrived" | "Your chauffeur has arrived" |

"Track driver" on a trip follows that booking, even when a newer one exists.

The client's booking forms (Airport, By the Hour, Full Day) need a pickup, date
and time before a vehicle can be chosen.

## Live location

On a trip, the driver app streams the phone's GPS to `driver_locations/<uid>`.
Each write holds `lat`, `lng`, `heading`, `speed`, `accuracy` (metres) and
`updatedAt` (server time). It writes at most every 4 s, or every 30 s while
parked.

**Driver app.** The Active Trip screen says whether the client can see them:

| What the driver sees | When |
| --- | --- |
| "Sharing your live location with the client" and the accuracy | A fix in the last minute |
| "Weak GPS signal · last fix 90s ago" | No fix for over a minute, or the phone reports a weak signal |
| "Location is off" with iPhone and Android steps and **Try again** | Location is blocked for the site |
| "Location sharing is off" with **Turn on** | Sharing stopped mid-trip |

- The screen stays awake during a trip (Wake Lock).
- Going offline mid-trip keeps sharing until the trip ends.
- Coming back to the app sends a fresh fix straight away.

**Client app.** From `en_route` the tracker shows:
- the chauffeur's real position, and a gold marker for the pickup (or, once
  onboard, the drop-off);
- the ETA from a road route, OSRM's public router, from where the chauffeur
  is now. It re-routes after 60 s or 250 m of movement, and between re-routes
  it's scaled by the distance left. Until a route comes back it's a
  straight-line estimate, labelled "estimate". It says **Arriving** within
  150 m.
- how fresh the position is: "Live GPS · updated 12s ago". After 2 minutes
  with no update it turns amber: "Last seen 3 min ago · signal may be weak".

Nothing is simulated with Firebase on. With no fix yet, the client sees
"Waiting for your chauffeur's location". The shared tracking link does the same.
Fixes with impossible coordinates, or accuracy worse than 1.5 km, are ignored.
The demo build (no Firebase) keeps the simulated car.

ETA maths: `apexvip-web/src/trips/eta.ts` (tests in `eta.test.ts`), bundled
into `apexvip-engine.js`.

**In the browser vs the ApexVIP Driver app.** In Safari or Chrome, the phone
stops sharing location when the page is in the background or the screen locks,
so the driver keeps it open on screen. The **ApexVIP Driver** iPhone app
(`driver-ios-app/`, see `docs/apexvip-driver-ios-app.md`) loads the same page
but keeps sharing with the phone locked or Maps in front. In the app:
- location comes from the BackgroundGeolocation plugin;
- writes go through native HTTP to Firestore's REST API, under the same rules
  and with the same fields;
- a blocked permission shows **Open Settings**, and sharing restarts on its own
  when the driver comes back.

**Limits:**
- Swiping the app closed stops sharing, in the app as well as the browser.
- OSRM's ETA has no live traffic.
- Any signed-in user can read `driver_locations`. Limiting it to the client
  on that driver's active booking is a follow-up.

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
