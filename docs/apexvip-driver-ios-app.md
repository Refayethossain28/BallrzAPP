# ApexVIP Driver — iPhone app

The driver app lives in `driver-ios-app/`. It's a Capacitor 6 shell, set up
like the client app in `ios-app/` (see `docs/apexvip-ios-app.md`). It loads the
**live driver page from `https://apexvip.uk/apexvip-driver.html?native=1`** and
adds one thing a web page can't do: **share the driver's location with the
phone locked or another app in front**.

## Why it's needed

In Safari or Chrome, the phone stops a page's location as soon as it's in the
background or the screen locks. A driver using Maps, or a phone locked in a
cradle, goes dark: the client sees "Last seen 3 min ago". Only an installed
app can keep location running in the background.

## What's in it

| Piece | Detail |
| --- | --- |
| App ID / name | `uk.apexvip.driver` / ApexVIP Driver |
| Minimum iOS | 17.0 (Xcode 27 won't build for 13). The Podfile's `post_install` raises every pod to match |
| Scene start-up | iOS 27 needs it: `UIApplicationSceneManifest` in `Info.plist` and a `SceneDelegate` in `AppDelegate.swift`. Without them the app opens to a black screen |
| Background location | `@capacitor-community/background-geolocation` 1.2.26 (pinned), `UIBackgroundModes: location`, the permission text in `Info.plist` |
| Icon and splash | Same as the client app |
| Job alerts (push) | `@capacitor/push-notifications`, plus the FirebaseMessaging pod to turn the APNs token into an FCM token in `AppDelegate.swift`. The push entitlement (`App/App.entitlements`) is on Release builds only. See "Job alerts" below |
| Other plugins | App, Splash Screen, Status Bar |
| Firebase | FirebaseMessaging only, for job alerts. Sign-in, Firestore and the rest run in the page, as on the web |

The page decides what to use: inside the app it uses the plugin and native
HTTP for location writes; in a browser it uses the browser's location as
before. So **almost every change ships by merging to `main`**, with no new
app build. A new build is only needed for native changes: plugins, icon,
`Info.plist`.

## Building on a Mac (first time)

Prereqs: the current Xcode (App Store Connect only accepts builds from recent
versions), CocoaPods (`brew install cocoapods`), Node 20+.

The app builds and runs without a `GoogleService-Info.plist`. It only needs one
for job alerts (see "Job alerts" below).

```bash
cd driver-ios-app
npm install
npx cap sync ios        # runs pod install
npx cap open ios        # opens Xcode
```

In Xcode:

1. **Signing & Capabilities** → choose your Apple Developer team. Xcode can
   register the bundle ID `uk.apexvip.driver`.
2. Background location is already on (`Info.plist` → `UIBackgroundModes` →
   `location`). If Xcode lists **Background Modes**, "Location updates" is
   ticked. Nothing else to add. The camera message (for document and
   car-interior photos) and `ITSAppUsesNonExemptEncryption = NO` are in
   `Info.plist` too. Without the camera message, iOS closes the app the moment
   a driver chooses Take Photo.
3. Run it on a real iPhone. The simulator can fake a location, but only a phone
   shows real background behaviour.

## Job alerts (push)

The server pushes:

- **a new job** to every driver in the job's market who could take it, online
  or offline. Offline drivers are only told once the team has approved them
  (the app won't let anyone else go online). Nobody on a trip is told, and
  nobody off the road with an expired document. That covers jobs dispatched
  for a client booking, jobs broadcast from the admin console, and jobs put
  back on offer.
- **a job the team assigns by hand** (admin console → Assign) to that driver,
  online or not, until they accept it.

**Quiet hours.** Overnight, offline drivers aren't told about new jobs. By
default that's 22:00 to 07:00 in the job's market time: UK time for London,
Gulf time for Dubai. Online drivers still hear every new job, and a job the
team assigns still alerts its driver, whatever the hour. The team sets the
hours in the admin console → Bookings → Quiet hours, saved in
`settings/dispatch.quietHours`. Setting the same start and end turns quiet
hours off.

The app rings a new job itself while it's on screen. The push is for a phone
that's locked, has another app in front, or is offline. Tapping it opens Home,
where the offer rings, or Jobs → Upcoming for an assigned job. A driver who's
offline is told to go online first. Drivers who don't want alerts while off
duty can turn them off in iPhone Settings → Notifications → ApexVIP Driver.

The app asks drivers to allow notifications when they sign in. The same alerts
reach drivers using the website in a browser that supports web push: Chrome on
Android or a computer, or the site added to an iPhone's Home Screen. A browser
asks the first time the driver goes online.

### Setting it up (once, needs a paid Apple Developer account)

A free Apple account (Personal Team) can't use push. The app still builds and
works on one, just without alerts.

1. **Register the app in Firebase.** Firebase console → Project settings →
   General → Add app → iOS, bundle ID `uk.apexvip.driver`. Download its
   `GoogleService-Info.plist` and drag it into Xcode's **App** folder, with
   "Copy items if needed" and the **App** target ticked. It's ignored by Git;
   don't commit it.
2. **Give Firebase an APNs key.** The client app's key works for this app too,
   if there is one. Otherwise, Apple Developer → Keys → create a key with
   **Apple Push Notifications service (APNs)** and download the `.p8`. You can
   only download it once. Then Firebase console → Project settings → Cloud
   Messaging → the `uk.apexvip.driver` app → **APNs Authentication Key** →
   upload it with its Key ID and your Team ID.
3. **Build with Release.** Archive (for TestFlight or the App Store) uses
   Release, which carries the push entitlement. Running from Xcode uses Debug,
   which leaves it out so a free account can still build the app. To try
   alerts from Xcode with a paid team, set Product → Scheme → Edit Scheme →
   Run → Build Configuration to **Release**.

To check: sign in on the phone and go online. Allow notifications, lock the
phone, then broadcast a job from the admin console. The alert should arrive
within a few seconds.

## Checking it on a phone

1. Sign in as a driver, then start a trip (Jobs → Upcoming → Start trip).
2. When asked, choose **Allow While Using App**. Active Trip shows "Sharing your
   live location with the client · Keeps sharing with your phone locked".
3. Lock the phone, or open Maps, and move around for a few minutes. A blue
   location pill shows the app is still sharing.
4. On the client's tracker, "Live GPS · updated …" should keep counting from a
   few seconds and the car should keep moving. It shouldn't turn amber.

iOS may later ask whether to keep sharing in the background. **Change to
Always Allow** is the most reliable choice. While Using also works once a trip
is running, because sharing starts with the app open.

## Getting it to drivers

- **TestFlight** is the quickest way to start. Add drivers as testers, either
  by email or with a public link. The first build for outside testers needs a
  short Beta App Review. Each build expires after 90 days, so upload a fresh
  one before then.
- **App Store, unlisted**: a permanent listing that only people with the link
  can find. It goes through full App Review.

Check Apple's current rules in App Store Connect; the limits change.

### App Review notes (background location)

Apple checks that background location is really needed. Say so plainly:

> ApexVIP Driver is for our licensed chauffeurs. During a booked trip, the
> chauffeur's location is shown to the passenger waiting for pickup, including
> while the chauffeur uses navigation or has the phone locked in a cradle.
> Location is only shared while the driver is online or on a trip, and stops
> when they go offline.

Include a demo driver account that has a test trip assigned.

## Good to know

- **Swiping the app closed stops sharing.** Drivers should leave it open in the
  background until the trip ends.
- **Payout setup (Stripe)** opens in Safari, as any outside site does from the
  app. The app refreshes the payout status when the driver comes back.
- **Android:** the page code already works with the same plugin on Android. An
  Android build needs:
  - `npm i @capacitor/android@6` and `npx cap add android`;
  - `"android": { "useLegacyBridge": true }` in `capacitor.config.json`, so
    updates don't stop after 5 minutes in the background;
  - building in Android Studio.

## Tests

- `functions/test/push.emulator.mjs`, part of `npm run test:emulator`, runs the
  real alert triggers in the emulator. A new job reaches exactly the drivers in
  its market with a device who could take it: online, or offline and approved.
  It doesn't reach a driver on a trip, off the road, or not yet approved. A claim or an edit reaches no one, and
  a job put back on offer alerts the drivers again. A dispatched client booking
  alerts them with the driver's pay. In quiet hours a new job reaches online
  drivers only. An assigned job reaches that driver only, even in quiet hours.

- `npm test` and the e2e checks cover the page in a browser.
- The in-app path, with a fake Capacitor bridge, was checked headless:
  - the watcher keeps running in the background;
  - writes go through native HTTP, falling back to the SDK if they fail;
  - a refusal shows Open Settings, and sharing restarts on return;
  - a late update after the trip is ignored.
- The native write (`locationCommitBody`) was replayed against the Firestore
  and Auth emulators running `firestore.rules`:
  - the driver can write;
  - another user, or no sign-in, is refused;
  - `updatedAt` is server time;
  - other fields are kept.
