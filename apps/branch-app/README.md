# Crumb Branch for Android tablets

Opens the Incoming orders screen full screen, keeps the tablet awake, plays the new-order chime
without a tap, and prints kitchen tickets straight to the branch's receipt printer (LAN or Wi-Fi,
ESC/POS on port 9100). It gives the page the same `window.crumbBranch.print()` as Crumb Branch for
Windows, so the screen doesn't care which one it runs in.

Printers must be on the branch's own network (10.x, 172.16-31.x, 192.168.x or a `.local` name) on
ports 9100-9109, and only Crumb pages (admin / dispatch, live or staging) can print.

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
- Hold the bottom-left corner for 1.5 s to switch live / staging or reload.
- Pin the app (Android "App pinning") so staff can't leave it by accident.
