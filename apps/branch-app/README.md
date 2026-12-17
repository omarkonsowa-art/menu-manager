# Crumb Branch for Android tablets

Opens the Incoming orders screen full screen, keeps the tablet awake, plays the new-order chime
without a tap, and prints kitchen tickets straight to the branch's receipt printer (LAN or Wi-Fi,
ESC/POS on port 9100). It gives the page the same `window.crumbBranch.print()` as Crumb Branch for
Windows, so the screen doesn't care which one it runs in.

Printers must be on the branch's own network (10.x, 172.16-31.x, 192.168.x or a `.local` name) on
ports 9100-9109, and only Crumb pages (admin / dispatch, live or staging) can print.

## SUNMI handhelds (V2 and the like)

On a SUNMI device the app finds the receipt printer built into it (through SUNMI's printer service,
`modules/crumb-sunmi-printer`, using `com.sunmi:printerlibrary`), and tickets print there with no
address to set. The page sees it as `crumbBranch.builtIn = { paper: 58 }`.

The V2 runs Android 7.1. The dashboard needs Android System WebView 111 or newer (the newest for
Android 7 is 119). If the device's is older, the app says so instead of showing a blank page:
update "Android System WebView" from the SUNMI App Store. Tap the bottom-left settings button to see the
WebView version and whether the built-in printer was found.

## Build an APK to install on a tablet

Kept outside the npm workspaces, like the guest app.

```sh
cd apps/branch-app
npm install
npx eas-cli build -p android --profile tablet
```

This needs an Expo account (the free plan is enough for a few builds a month). Download the APK from
the build page and open it on the tablet (allow "install unknown apps" once).

## On the tablet

- Sign in once; the app remembers it.
- Tap the bottom-left settings button to switch live / staging or reload.
- Pin the app (Android "App pinning") so staff can't leave it by accident.
