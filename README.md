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

- **Guest analytics** (built, **switched off** until going live is approved): with
  `ANALYTICS = "on"` the menu loads the collector (`/a/c.js`), shows a Privacy link with a
  "Stop measuring this browser" switch (`/m/:token/privacy`), and posts event batches to
  `/a/events`. The guest worker only checks size and drops known bots, then puts the batch on a
  Cloudflare Queue; the consumer forwards it to the analytics service (`apps/analytics`), which
  validates each event (bad ones go to a quarantine table with the reason), corrects phone clocks,
  stores each event once in a month-partitioned Postgres table, keeps IP addresses only in a
  separate table for 30 days, and rebuilds daily rollups (Africa/Cairo days) with the same
  counting rules the tests use. The read API for the dashboards:
  `GET /analytics/branches/:id/{summary,dishes,categories,searches,promotions}`,
  `GET /analytics/brands/:id/{summary,branches,dishes,categories,searches,promotions}` and
  `GET /analytics/platform/{summary,branches}` (super admin), all with `?from=&to=` (YYYY-MM-DD).
  Rates are hidden below 30 observations, and failed-search text below 2 sessions.
- **Analytics accuracy tests** (`tests/analytics-accuracy.test.ts`): scripted guests browse the
  real test menu in Chromium with analytics on, and what reaches Postgres through the whole
  pipeline is checked against the expected results from the
  [analytics measurement spec](https://claude.ai/code/artifact/4cb3ea0c-abbb-409b-8c31-41a4b24dbe03):
  a fast fling counts no views, a quick close is not a view, locked-phone and idle time add nothing,
  resent batches are stored once, searches settle on the last query and say why they failed,
  staff phones and opted-out browsers stay out, and the dashboard figures after the rollup match.
  There is no dish detail view yet, so the tests inject a stand-in dialog.

Not built yet: sign-in and roles (the API trusts an `X-Actor` header, so it must not be exposed
publicly), the dashboard UI, schedules, promotions, My list, images, the analytics dashboard screens.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Shared types, pricing engine, snapshot builder |
| `packages/db` | Drizzle schema and migrations (Postgres; PGlite locally, Neon later) |
| `packages/importer` | Spreadsheet reader and import preview |
| `packages/analytics` | Measurement rules v1, guest-side collector, reporting rules (`computeMetrics`) |
| `packages/analytics-server` | Event ingest, partitioned storage, daily rollups, dashboard queries and routes |
| `apps/api` | Hono management API (runs on Node locally, Workers later) |
| `apps/guest` | Guest menu Worker |
| `apps/analytics` | Analytics service: ingest, rollups, read API |
| `scripts` | Local stack, seed, guest-only server |
| `tests` | Milestone acceptance tests (real Workers runtime via Miniflare) |

## Run it

```sh
npm install
npm test            # unit, milestone acceptance and analytics accuracy (needs Chromium)
npm run seed        # imports the test sheet into .data/ and prints both branch menu URLs
npm run dev         # guest menu on :8787, API on :8788
npm run guest       # guest menu only, no API or database (outage check)
ANALYTICS=on npm run dev   # also measure the local menu; read API on :8789/analytics
npm run build:collector    # after changing packages/analytics, regenerate the guest bundle
```

Prices in `tests/seekh-mashwy-test-prices.xlsx` are random test values, and every menu built from
it shows a "test prices" notice.

## Not yet set up

Cloudflare (Workers, KV, R2) and Neon accounts. `apps/guest/wrangler.toml` has placeholder ids.
