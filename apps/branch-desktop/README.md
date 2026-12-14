# Crumb Branch for Windows

The branch's **Incoming orders** screen in its own window, for a PC at the pass. It's the same web
screen as on the dashboard, plus three things a browser tab can't do:

- **Silent printing.** New orders' kitchen tickets go straight to the receipt printer on the branch
  network (LAN or Wi-Fi, port 9100), with no print dialog. The screen asks for the printer's address once.
- **Sound without a tap.** The new-order chime plays as soon as the app opens.
- **Screen stays on** while the app is open.

The screen finds the app through `window.crumbBranch` (`preload.cjs`):

```ts
window.crumbBranch = { version: 1, platform: "windows", print(job: { host: string; port?: number; data: string /* base64 ESC/POS */ }): Promise<void> };
```

`printer.cjs` sends the bytes over TCP. It only takes printers on the branch's own network (10.x, 172.16-31.x,
192.168.x or a `.local` name) and ports 9100-9109. Only Crumb pages may print (`main.cjs`).
Tests: `tests/branch-desktop-printer.test.ts`.

## Live or staging

It opens `https://admin.crumblabs.app`. Press **Alt** for the menu, then **Crumb Branch → Use staging**
to switch to admin-test (remembered on that PC). `--url=` or `CRUMB_URL` override both.

## Why it isn't an npm workspace

Electron and its builder are a few hundred MB; as a workspace they'd land in every `npm ci` (CI, deploys).
The root `package.json` leaves `apps/branch-desktop` out, like `apps/guest-app`.

## Build

```sh
cd apps/branch-desktop
npm install
npm start                # run it here
npm run dist:win         # dist/Crumb Branch-<version>-win.zip: unzip on the PC and run "Crumb Branch.exe"
```

The build is a zip (no installer yet: making the installer from Linux needs Wine, which failed here;
a Windows machine or CI runner can add `nsis` to `build.win.target`). It isn't code-signed, so
Windows SmartScreen asks once ("More info → Run anyway").
