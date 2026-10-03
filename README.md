# Menu Manager

QR menu platform for TFG and Mabroom. This repository holds milestone 1: the Seekh Mashwy
menu imported into one shared catalog and live on two test branches.

## What works

- **Import** of the Seekh Mashwy spreadsheet layout (`.xlsx`) into a preview that lists data
  problems (missing prices, same name with different details, English/Arabic swapped, stray
  whitespace) before anyone accepts it. Repeated dishes become one product placed in several
  categories. Re-importing updates products in place.
- **PDF and photo import with Claude**: upload a PDF (up to 15 pages, 20 MB) or a photo of a menu
  to the same import endpoint. Claude reads it into the same preview as a spreadsheet, keeping
  names in the language printed and never inventing prices or translations. Every dish read with
  less than full confidence, or with fields Claude wasn't sure of, is flagged with its page for a
  person to check before accepting. `estimate=1` prices the job first (token counting is free);
  a job is refused before it could pass the per-job limit ($1), the organization's monthly limit
  ($20) or 3 paid imports per branch per month. Up to 2 retries; the same file is never paid for
  twice in an organization. Each job records its model, attempts, tokens and cost
  (`GET /api/imports/:id`), and `GET /api/brands/:id/imports/ai-budget` shows the month's spend.
  Set `ANTHROPIC_API_KEY` to turn it on (`IMPORT_AI_MODEL`, `IMPORT_AI_*_USD*` and
  `IMPORT_AI_MAX_PAGES` tune it; the default prices of $3/$15 per million tokens should be checked
  against Anthropic's current price list).
- **Master catalog per brand**; branches activate products instead of copying them.
- **Catalog editing** in the dashboard: new dishes (Arabic and English names and descriptions,
  master price, optional internal SKU and POS reference that guests never see), new and renamed
  sections, a dish in several sections, section and dish order, and archive with restore instead of
  delete. Archived dishes and sections leave branch menus on the next publish and come back where
  they were; a section placing a dish that no longer exists blocks publishing. Routes:
  `GET /api/brands/:id/catalog/editor`, `POST /api/brands/:id/products`, `PUT /api/products/:id/sections`,
  `/api/products/:id/archive` and `/restore`, `POST /api/brands/:id/categories`,
  `PUT /api/brands/:id/categories/order`, `PATCH /api/categories/:id` (+ `/archive`, `/restore`),
  `PUT /api/categories/:id/products` (dish order), `DELETE /api/categories/:id/products/:productId`.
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
- **Audit log** of every change, sign-in, failed sign-in, approval, publication, access change and
  export, with the person, their organization, the brand and branch concerned, and before/after
  values (passwords and tokens are never stored). A database trigger refuses any update, delete or
  truncate, so entries are permanent. `GET /api/audit` shows each reader only the scopes their
  `audit.view` covers, with filters (`brandId`, `branchId`, `actor`, `action`, `entity`, `from`,
  `to`), paging (`before`, `limit`) and `format=csv`; exports are logged too. The platform console
  reads `GET /api/platform/audit`. Retention is the pilot plus 24 months; removing older entries
  will be a database-owner job, since the API can't delete them.
- **Sign-in and accounts**: email and password (PBKDF2), HttpOnly session cookie, invitation and
  password-reset emails in English and Arabic, sign-out everywhere on password change.
- **Super admin console API** (`/api/platform/*`): create organizations and brand shells, create
  Owner accounts and connect them to all brands or chosen brands, disable Owners, add or remove
  admins (at least one super admin always remains). It cannot change menus, prices or branding.
- **Team API for Owners** (`/api/team/*`): create and edit roles from capabilities, invite people
  with a role per organization, brand or branch (optionally expiring), remove access. Nobody can
  give access they don't hold themselves; only the console gives the Owner role.
- **Permission checks** on every restaurant route, scoped to the brand or branch touched. Other
  organizations' ids answer "not found". The permissions plan is in the project files
  (`permissions/roles-and-approvals.md`).
- **Approvals before publishing**: each publish compares the draft with what guests see and sorts
  the differences into master prices, branch prices, availability, catalog and menu. Master and
  branch prices need someone other than the person who changed them (Owners may approve their own;
  an Owner can switch branch-price approval off per branch). Approval is tied to the exact draft, so
  any later edit means asking again. Approvers get an email, and so does the requester when it's
  decided. `GET /api/branches/:id/changes` lists what is waiting.
- **Sold-out changes go live at once** as an availability-only release built from the live menu, so
  a price change waiting for approval never slips out with them.
- **Sizes and extras**: the catalog's "Sizes and extras" editor adds, renames, reorders and removes
  a dish's sizes, choices and extras with master prices (`PUT /api/products/:id/option-groups`).
  Choices and extras take a minimum and maximum; impossible limits (min above max, or more required
  picks than options) are refused on save and block publishing. A branch can mark one size or
  extra sold out (greyed on the guest page) or hidden (left off), like a dish
  (`PUT /api/branches/:id/options/:optionId/availability`). Guests see "Choose 2 · Required" or
  "Choose up to 3" and can't add the dish to their Order until the choices are complete.
- **Scheduled menus**: a brand defines menus (Breakfast, Lunch, Ramadan…) as ordered sets of
  sections, and each branch runs them on its own schedule and priority, with one fallback menu shown
  whenever no other menu is on (publishing is blocked without it). Schedules are optional date
  ranges plus weekly hours, read in the branch's timezone (`Africa/Cairo` by default, daylight
  saving included) as `[start, end)`. Routes: `/api/brands/:id/menus`, `/api/menus/:id`,
  `/api/branches/:id/menus/:menuId`, `PATCH /api/branches/:id` for the timezone.
- **Dish hours**: a single dish can have its own schedule from the same engine (breakfast-only
  foul, an Eid week), set once on the master catalog with `PUT /api/products/:id/schedule` and read
  in each branch's timezone. Outside its hours the dish leaves its sections (search says "not
  available now"), the page refreshes at the boundary, and a dish already on the guest's Order is
  marked "Not available now" and left out of the estimate instead of disappearing.
- **Promotions**: fixed price, percentage off or amount off, aimed at dishes, whole sections
  (each dish counted once) or single sizes/extras, for chosen branches or all of them, with a
  schedule from the same engine (happy hour is just weekly hours). One offer wins per price, by
  priority; offers never stack, and two offers with the same priority that could overlap on the
  same price block publishing. Offers that don't lower a price are skipped with a warning; offers
  that can make a dish free need `promotion.zero_price` and an Owner's approval. Promotions are part
  of each branch's draft and need a second person's approval (`approve.promotion`), and an offer
  price that moves because the price under it changed is listed for approval too. Branch managers
  can't create them. Routes: `/api/brands/:id/promotions`, `/api/promotions/:id` (+ `/archive`).
- **Offer prices in the published menu**: offer prices are worked out once at publish and stored
  per dish with their promotion id and schedule; the guest page picks the offer that is on, shows
  the branch price struck through beside it, and marks the card with `data-promotion-id`. Pages
  are cached no longer than the next menu or offer switch and reload themselves at it (keeping the
  scroll position). `GET /api/branches/:id/preview?at=…` shows the menu and every price at any time.
- **Analytics hooks** (no tracking yet): dish cards carry `data-product-id` and `data-placement-id`
  (`categoryId:productId`), sections carry `data-category-id`, the page embeds `#menu-meta` with
  `publicationId`, `branchId`, `brandId` and `qrId`, hidden dishes are listed for search only so a
  failed search can say "not available now", and each served menu writes one Analytics Engine data
  point per branch. Snapshots store each offer's `promotionId` and schedule per product, and cards
  showing an offer carry `data-promotion-id`. Still to honour when that feature lands: dish detail
  opens come from click/keyboard handlers, never touchstart.
- **Brand design** (API only; the guest page doesn't apply it yet): each brand has a draft design
  (template, layout, colors for light and dark, fonts, type size, corners, button shape, shadow,
  background, logo, section covers, social links) saved with a revision number so two editors
  can't overwrite each other. Two templates: `charcoal-gold` (the guest menu mockup, seeded on
  Seekh Mashwy) and `classic-cards`; switching template changes the layout and keeps the brand's
  colors and fonts unless `adoptBranding` is set. Low-contrast colors are warned about, not
  blocked. Banners (static or carousel) can be brand-wide or per branch, scheduled, and linked to
  a section or promotion. The published snapshot carries the design as `brand.design`;
  `designCss()` turns it into CSS custom properties and `fontsUrl()` into a Google Fonts link.
  Guests see changes at the branch's next publish or through a design release, both under the
  branding approval rule (Marketing needs a brand manager or Owner; they don't). Routes:
  `/api/design/templates`, `/api/brands/:id/design` (+ `/template`, `/preview`, `/release`),
  `/api/brands/:id/banners`, `/api/banners/:id` (+ `/archive`).
- **Version history and going back**: every publish is kept as a version. `GET
  /api/branches/:id/history` lists them with what each changed; `/history/:publicationId` returns
  the snapshot guests saw. Going back (`POST /api/branches/:id/rollback`) publishes the old version
  again as a new "rollback" version, keeps today's sold-out states, and by default puts the
  branch's own dishes and prices back in its draft. It follows the approval rules like a publish:
  `GET /api/branches/:id/rollback/:publicationId` shows what it would change, and
  `POST /api/branches/:id/rollback-requests` asks a second person when prices change. A brand can
  put its master catalog back to any published version (`GET /api/brands/:id/catalog/history`,
  `POST /api/brands/:id/catalog/restore`); that edits the draft, so each branch's next publish
  asks for approval as usual.
- **Bulk editing**: change many master prices at once by dish or section (`POST
  /api/brands/:id/bulk/prices`: set, percent or amount, optional rounding; size prices move with
  the base price), or many dishes on many branches (`POST /api/brands/:id/bulk/branch-products`:
  add or remove, sold out, branch prices up or down or cleared). Both take `dryRun: true` to show
  what would change, and check every branch before writing anything. Open a branch set up like
  another (`POST /api/brands/:id/branches/clone`), copy one branch's setup onto another (`POST
  /api/branches/:id/copy-setup`), and reuse sections with their dishes from another brand (`POST
  /api/brands/:id/categories/copy`).
- **Several branches at once**: `POST /api/brands/:id/publish` publishes all (or chosen) branches
  and publishes none if any still needs an approval the publisher can't give;
  `POST /api/brands/:id/approval-requests` asks for each branch that needs it, and
  `POST /api/approval-requests/decide` approves or rejects many requests in one go.
- **Printable QR codes**: codes for a whole branch or one per table (`POST /api/branches/:id/qr`
  with `{ table }` or `{ tables: [...] }`), switched off when a card is lost and back on (`PATCH
  /api/qr/:token`), effective at once. Each code holds only `/m/<token>`, which points at the
  branch rather than a menu version, so menu, price, name and address changes never need a reprint
  (keep the guest domain stable for the same reason). Exports: `GET /api/qr/:token/code.svg|png|pdf`
  and `GET /api/branches/:id/qr/sheet.pdf`, an A4 sheet of six cut-out table cards per page.
  PDF text is Latin only (built-in Helvetica); the SVG caption can be Arabic.
- **Dish photos**: upload a JPG, PNG or WebP (up to 10 MB and 25 megapixels) from a dish in the
  catalog. The dashboard resizes it to 320, 640 and 1280 px wide WebP in the browser (JPEG where
  the browser can't make WebP; Workers can't run an image library); the API checks every file's real
  format and size from its bytes and stores them with the original in R2 under
  `media/<brandId>/<hash of the original>…`, never overwritten. The guest worker serves them at
  `/media/…` with year-long immutable caching, and the menu uses `srcset`/`sizes`, explicit
  dimensions, lazy loading below the first dishes and an optional focal point, with the section's
  drawing underneath so a missing or slow photo never holds the menu up. Each publication keeps
  the exact photo it was published with, so history and going back show the right one.

- **Staff dashboard** (`apps/dashboard`, React + Vite): sign-in, invitations and password resets;
  brand catalog and master prices, with hours per dish; each branch's dishes, branch prices (including size prices) and
  sold out / hidden, usable on a phone; brand menus (such as Breakfast) and each branch's menus,
  hours and time zone; offers with branches, targets, priority and schedule; menu import from Excel,
  or from PDFs and photos read by Claude with the cost shown before reading; preview and publish
  with a live phone preview of the draft in Arabic or English at any date and time, problems that
  block publishing and offer warnings, approval requests, QR links, published versions and restore;
  brand design (template, layout, colors, fonts, shapes, logo and links) with a live sample preview,
  banners, and releasing a design to branches; approvals inbox; Team (people, roles, approval rules); activity log with CSV export;
  and the platform console for organizations, Owners and admins. Screens and buttons follow what the
  signed-in person can do; the API still checks every request.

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
  Dishes are opened through the menu's own dish sheet, which reports opens, closes and Order
  changes to the collector; cards redrawn after a language switch are still measured.
- **Running costs and reliability** (platform console, super admin; `packages/ops`,
  `apps/api/src/routes/ops.ts`): estimated cost per branch, per 1,000 menu visits and per AI
  import job, with menu delivery, photos, analytics, publishing and fixed plans kept apart, from
  recorded usage and an editable price list (list-price assumptions until real invoices exist);
  public-menu availability per branch against the 99.9% monthly target and publish health, from a
  synthetic checker (`scripts/uptime-check.ts`, `.github/workflows/uptime.yml`, schedule off until
  approved, needs `OPS_TOKEN`); and the 1.5 million visits a year capacity plan.
  `tests/menu-load-time.perf.test.ts` (run alone with `npm run test:perf`, and `scripts/perf-menu.ts <url>`) times the first dish names and
  prices on a throttled phone against the 2 s typical / 3 s p95 target, and `scripts/load-test.ts
  <url> --profile peak|surge|stress` replays mealtime peaks and the PRD stress targets.
- **Analytics screens** (dashboard, **Analytics**): brand and branch pages with headline figures,
  a day-by-day chart, branches side by side, most viewed dishes, sections read, searches and
  promotions; the super admin gets **Analytics, all restaurants** in the platform console with
  brand and branch rankings and drill-down into any branch. Rates on fewer than 30 observations
  say "Not enough data", every page says the figures are browsing, never sales, and CSV downloads
  need `analytics.export`. Served from `/api/analytics` (`apps/api/src/routes/analytics.ts`).
  `npx tsx scripts/demo-analytics.ts` plus `npm run dashboard` shows them with 30 days of made-up visits.
- **Guest menu extras** (PRD sections 4 and 6): search and the Order list are switches in the
  Design page (**Guest features**, both on by default, released with the design); when nothing on
  a menu is available the page shows a branded note with when the menu is back and the branch's
  phone and WhatsApp (**Branches → Edit contact**, falling back to the brand's links); an optional
  brand QR code (**QR codes → Brand QR code with a branch picker**, `/b/:token`) opens a page where
  guests choose a branch, and never sits in front of branch or table codes; and guests can heart
  dishes into a Favorites chip kept on their phone per brand (`apps/guest/src/favorites.ts`).
  `scripts/guest-extras-e2e.cjs` walks through all four.
- **Badges and dietary tags** (dashboard, **Catalog and master prices**, "Add tags" on a dish): new,
  bestseller and spicy badges plus vegetarian and vegan, set by hand on the master dish (never
  guessed, no allergen claims, no calories). They show on the guest's dish card and dish sheet in
  both languages, and the guest page offers "Show only" chips for the dietary tags on the menu,
  working together with search. `scripts/dashboard-badges-e2e.cjs` walks through it.


Not built yet: scheduled releases, badges scheduled or scoped by branch.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Shared types, pricing engine, snapshot builder |
| `packages/db` | Drizzle schema and migrations (Postgres; PGlite locally, Neon in production via `npm run db:migrate`) |
| `packages/importer` | Spreadsheet reader and import preview |
| `packages/analytics` | Measurement rules v1, guest-side collector, reporting rules (`computeMetrics`) |
| `packages/ops` | Cost model, availability maths, uptime checker, capacity plan |
| `packages/analytics-server` | Event ingest, partitioned storage, daily rollups, dashboard queries and routes |
| `apps/api` | Hono management API (runs on Node locally, Workers later) |
| `apps/api/src/auth` | Capabilities and starter roles, passwords, sessions, permission checks |
| `apps/api/src/email` | Email sender (Resend in production, printed locally) and bilingual templates |
| `apps/api/src/routes` | Sign-in, platform console and Team routes |
| `apps/guest` | Guest menu Worker |
| `apps/dashboard` | Staff dashboard and platform console (React + Vite) |
| `apps/analytics` | Analytics service: ingest, rollups, read API |
| `scripts` | Local stack, seed, guest-only server |
| `tests` | Milestone acceptance tests (real Workers runtime via Miniflare) |

## Run it

```sh
npm install
npm test            # unit, milestone acceptance, accounts and permissions, and analytics accuracy (needs Chromium)
npm run seed        # creates local accounts, imports the test sheet into .data/, prints both branch menu URLs
npm run admin:create -- you@example.com "Your Name"   # one-time: first super admin, prints the set-password link
npm run dev         # guest menu on :8787, API on :8788
npm run dashboard   # staff dashboard on http://localhost:5173 (forwards /api to :8788)
npm run guest       # guest menu only, no API or database (outage check)
ANALYTICS=on npm run dev   # also measure the local menu; read API on :8789/analytics
npm run build:collector    # after changing packages/analytics, regenerate the guest bundle
```

`scripts/dashboard-e2e.cjs` walks through the dashboard in a real browser (Owner edits and publishes,
invites a branch manager, who marks a dish sold out and asks for a price approval, a second Owner
approves, the guest menu shows the result). `scripts/dashboard-offers-e2e.cjs` covers menus, hours,
offers, previewing at a time and PDF import (that last step needs AI import switched on),
`scripts/dashboard-design-e2e.cjs` covers design, banners and release,
`scripts/dashboard-history-e2e.cjs` covers version history, going back and catalog restore,
`scripts/dashboard-bulk-e2e.cjs` covers bulk prices, dishes across branches, branch cloning, publishing
branches together and approving several requests at once, and
`scripts/dashboard-qr-e2e.cjs` covers table QR codes, printing and switching a lost card off, and
`scripts/dashboard-photos-e2e.cjs` covers dish photo upload, focal point, the guest menu and removal, and
`scripts/dashboard-catalog-e2e.cjs` covers adding, placing, ordering, archiving and restoring dishes and sections. All need
Playwright installed separately.

`node scripts/guest-e2e.cjs <qr token>` walks the guest menu on a phone in a real browser (needs
Playwright, which is not a project dependency, and `npm run guest` running).

Prices in `tests/seekh-mashwy-test-prices.xlsx` are random test values, and every menu built from
it shows a "test prices" notice.

The seed signs in the way production will: a super admin (`admin@local.test`) creates the
"TFG & Mabroom" organization and two Owners (`owner1@local.test`, `owner2@local.test`, all brands),
who accept their invitation emails. All use the password `local-test-password`. Locally, emails are
printed to the console; set `RESEND_API_KEY` and `EMAIL_FROM` to send real ones through Resend.

## Not yet set up

Cloudflare (Workers, KV, R2, Hyperdrive), Neon, an Anthropic API key (for PDF and photo imports) and Resend accounts (Resend needs a verified sending domain). The Wrangler configs for the guest menu, API and dashboard have placeholder ids. How to set it all up, the secrets list, the database runbook, the go-live checklist and the pilot's running cost are in [docs/deploy](docs/deploy/README.md); deploys only run by hand from Actions → Deploy.
