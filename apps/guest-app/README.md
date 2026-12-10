# Mabroom guest app (iOS and Android)

The store app guests order from. Expo SDK 58 with Expo Router, one TypeScript codebase.
Plan: [Mabroom guest app: React Native plan](https://claude.ai/artifact/HprvFhncGuF16z9ykyRgLc).
Look: the guest ordering design canvas (forest, cream, sunshine, orange buttons with ink text).

It reads the same public endpoints as the web menu:

- `GET {apiBaseUrl}/public/brands/:slug/branches`: branches that take online orders, each with its menu token.
- `GET {guestBaseUrl}/m/:token/menu.json`: the branch's live menu.
- Orders and quotes (next PRs): `POST {guestBaseUrl}/m/:token/order[/quote]`.

Prices, schedules and option rules come from `@menu/core` (`packages/core`), the same code the web menu runs.

## Why it isn't an npm workspace

React Native brings a few hundred packages. As a workspace they would land in every `npm ci` (CI, deploys),
so the root `package.json` leaves `apps/guest-app` out and the app has its own `package-lock.json`.
It links `@menu/core` with `file:../../packages/core`, and `metro.config.js` watches that folder.

## Run it

```sh
cd apps/guest-app
npm ci
npx expo start          # scan the QR with Expo Go (iOS or Android)
npx tsc --noEmit        # typecheck
```

Settings live in `app.json` under `expo.extra` (`brandSlug`, `guestBaseUrl`, `apiBaseUrl`); they point at staging.
The Expo account owner is `okonsowa`. Store builds (EAS) wait for the Apple and Google developer accounts.
Only add packages with versions from `node_modules/expo/bundledNativeModules.json` (what `npx expo install` picks).
