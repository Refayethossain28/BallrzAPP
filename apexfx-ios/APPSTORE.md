# ApexFX on iPhone (Xcode)

This folder is the iPhone app for ApexFX, built with Capacitor. The app opens
the live ApexFX site (`apexfx--apexvip-1b4a9.us-central1.hosted.app`) in a
native window, so every web update goes straight to the app with no new
App Store release. Only native changes (icon, name, permissions) need one.

```
apexfx-ios/
  capacitor.config.json   app id uk.apexvip.apexfx, name, site address, colours
  make-icons.mjs          writes the App Store icon and launch image
  www/offline.html        shown when the phone has no internet
  ios/                    the Xcode project (generated, committed)
```

## What you need
1. **Apple Developer Program** membership (£79/year), at
   [developer.apple.com](https://developer.apple.com/programs/enroll/).
2. **A Mac with Xcode 16 or later** (or a cloud Mac such as Codemagic).

## Build on the Mac
```sh
git clone https://github.com/Refayethossain28/BallrzAPP && cd BallrzAPP/apexfx-ios
npm install
npm run sync      # writes the icons and syncs the iOS project
npm run open      # opens ios/App in Xcode
```
In Xcode:
1. Select the **App** target, then *Signing & Capabilities*. Tick
   "Automatically manage signing" and pick your team.
2. Plug in your iPhone, choose it at the top, and press **Run** (▶). Sign in
   with email and password and try an analysis.
3. When happy: **Product → Archive → Distribute App → App Store Connect →
   Upload**.

Then in [App Store Connect](https://appstoreconnect.apple.com): create the app
with bundle ID `uk.apexvip.apexfx`, add screenshots, fill in the privacy
questions (below) and submit. Give the reviewer a **demo account** with
complimentary Pro (set `comp: true` on its `apexfx_members` record in
Firestore), so they can see the AI features.

## What's different inside the app
The site sees `ApexFXiOS` in the app's user agent (`src/lib/native.ts` in
`trading-app`) and adjusts:
- **No buying.** Pro can't be bought in the app, and the app doesn't point
  anyone to buy elsewhere (App Store rule 3.1.1). People who subscribed on
  the website sign in and get Pro (rule 3.1.3(b)).
- **No Google sign-in.** Google blocks sign-in inside app web views. Email
  and password work. Leaving Google out also means "Sign in with Apple"
  isn't required (rule 4.8).
- **No web push toggle.** iOS app web views can't receive web push.
- **Delete account** is on the Account page (required by rule 5.1.1(v)). It
  cancels any Stripe subscription, removes the journal and deletes the
  sign-in. It's on the website too.

## Privacy questions (App Store Connect)
- **Contact info → email address**: used for the account (app
  functionality), linked to the user, not used for tracking.
- **User content → photos/screenshots** the user picks: sent to Anthropic for
  analysis (app functionality), not used for tracking.
- **User content → other**: the trade journal, stored in Firebase, linked to
  the user.
- **Purchases**: none in the app.
- No advertising, no tracking.
- **Privacy policy URL**:
  `https://apexfx--apexvip-1b4a9.us-central1.hosted.app/privacy` (read it
  and adjust it if anything is wrong).

## App Review risks to know about
- **Rule 4.2 (minimum functionality).** Apple sometimes rejects apps that
  are a website in a frame. ApexFX helps itself here with real features:
  screenshot analysis from the photo library, live signals, the journal. If
  it's rejected, the usual fix is to add native features (native push alerts,
  a home-screen widget), which can be done next.
- **Rule 3.2.1(viii) (trading).** That rule covers apps that *carry out*
  trades. ApexFX only gives analysis, and the risk notice is already shown.
  Say "analysis only, no brokerage or trading" in the review notes.

## Each release
Bump **Version** in Xcode (General tab), then Archive and upload. Web changes
need no new release.
