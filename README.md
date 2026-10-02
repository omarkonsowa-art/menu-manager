# Menu Manager

QR menu platform for TFG and Mabroom. This repository holds milestone 1: the Seekh Mashwy
menu imported into one shared catalog and live on two test branches.

## What works

- **Import** of the Seekh Mashwy spreadsheet layout (`.xlsx`) into a preview that lists data
  problems (missing prices, same name with different details, English/Arabic swapped, stray
  whitespace) before anyone accepts it. Repeated dishes become one product placed in several
  categories. Re-importing updates products in place.
- **Master catalog per brand**; branches activate products instead of copying them.
- **Branch price overrides** (base price and per option) that survive master price changes and re-imports.
- **Availability per branch**: available, sold out (label shown) or hidden.
- **Publishing**: each publish writes an immutable snapshot to R2 and then moves the branch's
  live pointer in KV. Unchanged menus don't create new versions. Rollback to any earlier version.
- **QR links** point at a branch token, never at a version, so printed codes keep working.
- **Guest menu** (Cloudflare Worker): Arabic (full RTL) and English, defaults to the browser
  language, remembers the guest's choice, search. It reads only KV and R2, so it stays up when the
  API, dashboard or database is down. Styled after the approved mockup: a swipeable category bar
  that follows the section on screen, an animated in-place language switch (the header never
  mirrors), and the guest **Order / طلبي**: a guest check kept on the phone (localStorage, per
  branch) that rises from the gold bottom bar. It shows an estimated total only and sends nothing.
  A service worker keeps the last menu so a refresh works with the connection down. The server
  draws the page in one language (about 33 KB compressed); both languages of that exact
  publication load right after from `menu.json?pub=…`, cached as immutable. Colors and timings
  are tokens at the top of `apps/guest/src/styles.ts`.
- **Audit log** of every change.
- **Analytics hooks** (no tracking yet): dish cards carry `data-product-id` and `data-placement-id`
  (`categoryId:productId`), sections carry `data-category-id`, the page embeds `#menu-meta` with
  `publicationId`, `branchId`, `brandId` and `qrId`, hidden dishes are listed for search only so a
  failed search can say "not available now", and each served menu writes one Analytics Engine data
  point per branch. Still to honour when those features land: snapshots store the resolved
  `promotionId` per product and time window, and dish detail opens come from click/keyboard
  handlers, never touchstart.

Not built yet: sign-in and roles (the API trusts an `X-Actor` header, so it must not be exposed
publicly), the dashboard UI, schedules, promotions, images, analytics.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Shared types, pricing engine, snapshot builder |
| `packages/db` | Drizzle schema and migrations (Postgres; PGlite locally, Neon later) |
| `packages/importer` | Spreadsheet reader and import preview |
| `apps/api` | Hono management API (runs on Node locally, Workers later) |
| `apps/guest` | Guest menu Worker |
| `scripts` | Local stack, seed, guest-only server |
| `tests` | Milestone acceptance tests (real Workers runtime via Miniflare) |

## Run it

```sh
npm install
npm test            # unit + milestone acceptance tests
npm run seed        # imports the test sheet into .data/ and prints both branch menu URLs
npm run dev         # guest menu on :8787, API on :8788
npm run guest       # guest menu only, no API or database (outage check)
```

`node scripts/guest-e2e.cjs <qr token>` walks the guest menu on a phone in a real browser (needs
Playwright, which is not a project dependency, and `npm run guest` running).

Prices in `tests/seekh-mashwy-test-prices.xlsx` are random test values, and every menu built from
it shows a "test prices" notice.

## Not yet set up

Cloudflare (Workers, KV, R2) and Neon accounts. `apps/guest/wrangler.toml` has placeholder ids.
