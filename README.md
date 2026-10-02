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
  language, remembers the guest's choice, category chips, search. It reads only KV and R2, so it
  stays up when the API, dashboard or database is down.
- **Audit log** of every change.
- **Analytics hooks** (no tracking yet): dish cards carry `data-product-id` and `data-placement-id`
  (`categoryId:productId`), sections carry `data-category-id`, the page embeds `#menu-meta` with
  `publicationId`, `branchId`, `brandId` and `qrId`, hidden dishes are listed for search only so a
  failed search can say "not available now", and each served menu writes one Analytics Engine data
  point per branch. Still to honour when those features land: snapshots store the resolved
  `promotionId` per product and time window, and dish detail opens come from click/keyboard
  handlers, never touchstart.

- **Analytics accuracy tests** (`tests/analytics-accuracy.test.ts`): scripted guests browse the
  real test menu in Chromium with the analytics collector loaded (`packages/analytics`), and the
  events they send are checked against the expected results from the
  [analytics measurement spec](https://claude.ai/code/artifact/4cb3ea0c-abbb-409b-8c31-41a4b24dbe03):
  a fast fling counts no views, a quick close is not a view, locked-phone and idle time add nothing,
  resent batches change nothing, searches settle on the last query and say why they failed, and
  staff phones and opted-out browsers stay out. The collector is not loaded by the live menu yet,
  and there is no event endpoint or dashboard; the tests inject the collector and a stand-in dish
  detail dialog.

Not built yet: sign-in and roles (the API trusts an `X-Actor` header, so it must not be exposed
publicly), the dashboard UI, schedules, promotions, My list, images, analytics.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Shared types, pricing engine, snapshot builder |
| `packages/db` | Drizzle schema and migrations (Postgres; PGlite locally, Neon later) |
| `packages/importer` | Spreadsheet reader and import preview |
| `packages/analytics` | Measurement rules v1, guest-side collector, reporting rules (`computeMetrics`) |
| `apps/api` | Hono management API (runs on Node locally, Workers later) |
| `apps/guest` | Guest menu Worker |
| `scripts` | Local stack, seed, guest-only server |
| `tests` | Milestone acceptance tests (real Workers runtime via Miniflare) |

## Run it

```sh
npm install
npm test            # unit, milestone acceptance and analytics accuracy (needs Chromium)
npm run seed        # imports the test sheet into .data/ and prints both branch menu URLs
npm run dev         # guest menu on :8787, API on :8788
npm run guest       # guest menu only, no API or database (outage check)
```

Prices in `tests/seekh-mashwy-test-prices.xlsx` are random test values, and every menu built from
it shows a "test prices" notice.

## Not yet set up

Cloudflare (Workers, KV, R2) and Neon accounts. `apps/guest/wrangler.toml` has placeholder ids.
