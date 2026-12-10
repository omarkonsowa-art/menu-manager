# Crumb Dispatch go-live (Mabroom's own delivery)

Mabroom delivers with its own drivers while Talabat drivers are unavailable. This is what has to
happen, in order, to put the Dispatcher Console, the driver app and customer tracking in real use.
Each line names who does it. Production needs Omar's own go-ahead. Secrets are set with
`wrangler secret put` and never written in chat, issues or this repository ([secrets.md](secrets.md)).

## What ships

| Piece | Worker | Staging | Production |
| --- | --- | --- | --- |
| Live updates | `dispatch-live` (no public route) | `dispatch-live-staging` | `dispatch-live` |
| API (dispatch, driver and tracking routes) | `menu-api` | `menu-api-staging` | `menu-api` |
| Dispatcher Console | `menu-dashboard` on its `dispatch*` host | `dispatch-test.crumblabs.app` | `dispatch.crumblabs.app` |
| Driver app | `crumb-dispatch-driver` | `driver-test.crumblabs.app` | `driver.crumblabs.app` |
| Customer tracking | `crumb-dispatch-track` | `track-test.crumblabs.app` | `track.crumblabs.app` |

The driver app and tracking are not part of the Deploy workflow's `all`: each is its own choice
(`dispatch-driver`, `dispatch-track`). Custom domains are attached by `wrangler deploy` from the
`routes` in each `wrangler.toml`, so `crumblabs.app` must be a zone on the same Cloudflare account.

## 1. Code (threads, Omar merges)
- [ ] Merged: new-run alert and screen kept awake (#244), WhatsApp the customer (#245), home-screen
      icons (#246), tracking link in the console (#247).
- [ ] Merged: the order entry screen in the console (plan step 1.3), so phone and WhatsApp orders
      can be typed in. Until then orders only come from the API or staging test data.

## 2. Secrets and settings (Omar, values never in chat)
- [ ] `MAPBOX_TOKEN` on the API (staging and production): travel times and address search. Without
      it Dispatch uses straight-line estimates and address search falls back to Google, if set.
- [ ] `MAPBOX_PUBLIC_TOKEN` on the API: the console map. Its URL restrictions must list
      `dispatch-test.crumblabs.app` and `dispatch.crumblabs.app` (and the `admin` hosts).
- [ ] Optional `GOOGLE_MAPS_API_KEY` with `MAPS_GEOCODER = "google"`, only if Mapbox finds
      Alexandria addresses badly.
- [ ] Already in `apps/api/wrangler.toml`, nothing to set: `TRACK_BASE_URL` (tracking links) and the
      `DISPATCH_LIVE` binding. `DISPATCH_TEST_MODE = "on"` is staging only.
- [ ] Guest app pushes (Mabroom app, customer-push.ts). Plain push notifications need nothing (Expo's
      push service), unless the Expo project turns on enhanced push security: then `EXPO_ACCESS_TOKEN`.
      Android pushes also need the FCM key uploaded to the Expo project (EAS credentials).
- [ ] iOS Live Activities, once the Apple Developer account works: an APNs key (.p8) from Certificates,
      Identifiers & Profiles → Keys, then `APNS_TEAM_ID`, `APNS_KEY_ID` and `APNS_PRIVATE_KEY` (the .p8
      text) on the API. `APNS_ENV = "sandbox"` while testing development builds; leave it unset for
      TestFlight and the App Store. Without them Live Activities only move while the app is open.

## 3. Deploy to staging (the deploy thread, through Actions → Deploy)
- [ ] `api-and-dashboard`: runs every migration set (Core first, then Dispatch), deploys
      `dispatch-live`, then the API and dashboard.
- [ ] `dispatch-driver`: the smoke check expects `/` 200 and `/api/driver/me` 401.
- [ ] `dispatch-track`: the smoke check expects `/` 200 and a made-up token 404.

## 4. Set up Mabroom on staging (Omar, in the app; threads can't sign in)
- [ ] Platform console: switch **Dispatch** on for the Mabroom organization.
- [ ] Dashboard → Team: give the dispatchers the **Dispatcher** role (supervisors **Dispatch
      supervisor**) on the delivering branch. They sign in on `dispatch-test` separately from the dashboard.
- [ ] Console → the branch: work through the setup checklist. The branch **location** (pin and
      address) is what the driver app's "Navigate to the branch" and travel times use.
- [ ] Console → Drivers: add each driver (name, phone, home branch, vehicle, orders per trip), then
      **Set PIN**. The PIN shows once: give it to the driver in person.
- [ ] Branch settings to check: target delivery time (`dispatch.sla_target_minutes`, default 40),
      prep time, delivery PIN rule (default **never**; keep it off for the first days), how long
      tracking links work after delivery (`dispatch.track_days`, default 7).

## 5. Rehearsal on staging (Omar and one driver, two phones)
- [ ] Driver: open `driver-test.crumblabs.app`, add it to the home screen, sign in with phone and
      PIN, **Start shift**, allow location. The console shows them available with a position.
- [ ] Dispatcher: enter a phone order with a cash payment (or make staging test data), assign it.
      The driver's phone buzzes and beeps (iPhone: sound only, after one tap in the app).
- [ ] Driver: Navigate opens Google Maps to the branch; **I'm at the branch** → tick the order → **Confirm pickup**.
- [ ] Dispatcher: **Get tracking link** → **Send on WhatsApp** to a test phone; the page shows the
      driver coming.
- [ ] Driver: Navigate to the customer, **Call** and **WhatsApp** work, **Arrived** → tick
      "I collected EGP …" → **Delivered**. The cash shows as held on the driver's screen.
- [ ] Driver: **Report a problem** once (for example customer unreachable): it reaches the console.
- [ ] Phone offline for a step (airplane mode, tap Arrived, back online): the step goes through.
- [ ] Driver tries **End shift** with cash held: refused until the cashier takes the cash in
      Console → Cash on delivery; then the shift ends.

## 6. Production (only on Omar's words)
- [ ] Omar says go. The deploy thread runs `api-and-dashboard`, `dispatch-driver`, `dispatch-track`
      for production, in that order.
- [ ] Repeat step 4 on production (Dispatch on, roles, branch location, drivers and PINs).
- [ ] One real delivery end to end with Omar watching the console, then hand over.

## Driver onboarding (one page to give each driver)
1. Open **driver.crumblabs.app** in Chrome (Android) or Safari (iPhone).
2. Add it to the home screen: Chrome menu → *Install app*; Safari Share → *Add to Home Screen*.
3. Sign in with your phone number and the 6-digit PIN your manager gave you.
4. **Start shift** when you arrive and allow location "while using the app". Keep the app open on
   the screen while working (it keeps the screen on) and the phone on a charger in the car or bike.
5. A new delivery buzzes and beeps. Follow the big button: Arrived → confirm pickup → Navigate →
   Arrived → collect the cash → Delivered.
6. Can't reach the customer or something goes wrong: **Report a problem**, don't just leave.
7. Before **End shift**, hand in the cash to the cashier.

## Known limits at launch
- A web app can't alert a locked phone or send location from the background: the app must stay on
  the screen. A native wrapper would fix both later.
- The driver sees the order number, customer, address, cash and notes, not the item list.
- Staff still enter delivery orders into Foodics by hand (Foodics sync comes later).
