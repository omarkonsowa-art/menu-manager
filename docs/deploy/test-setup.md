# Cheapest test setup

Omar's choice (3 October 2026): the cheapest hosting, for testing only. That is the **staging**
environment on Cloudflare and Neon's free plan in Frankfurt, holding **test data only** (test
prices, test accounts). Real guest or staff data waits for the Egypt PDPL transfer review.
Guest analytics is switched on here (Omar, 3 October 2026) so the numbers can be checked end to end
before the pilot; production keeps it off. Uptime checks and load tests stay switched off.

**Cost: $5 a month** (Cloudflare Workers Paid). Everything else is inside free allowances.

## Does it fit the free plans?

Checked against the providers' published limits on 3 October 2026.

| Piece | Free allowance | This app on test | Fits? |
| --- | --- | --- | --- |
| Workers CPU per request | Free: **10 ms**. Paid: 30 s | Signing in hashes the password with PBKDF2 (100,000 rounds): about 48 ms measured. Spreadsheet and PDF imports take far longer | **No.** Take **Workers Paid, $5/month**. It covers every Worker in the account and includes 10M requests and 30M CPU-ms a month |
| Workers requests | Free 100,000/day | A few hundred a day while testing | Yes |
| Cron triggers | Free 5 per account (Paid: 250) | 3 (scheduled releases every minute, daily organization deletions, analytics rollup every 5 minutes) | Yes |
| KV | Free 100,000 reads and 1,000 writes a day, 1 GB | One read per menu view; writes only on publish | Yes |
| R2 | 10 GB, 1M writes and 10M reads a month | Menu snapshots of a few hundred KB each | Yes. Cloudflare asks for a payment method to switch R2 on, which the $5 plan already needs |
| Hyperdrive | Free 100,000 queries/day | Dashboard use only | Yes |
| Analytics Engine | Free 100,000 data points/day | One per menu served | Yes |
| Queues | Workers Paid includes 1M operations a month | About 3 operations per batch of guest events | Yes |
| Neon Postgres | Free: 1 GB per project, 100 compute-hours a month, sleeps after 5 idle minutes, 6-hour restore window, Frankfurt available | Database well under 100 MB | Yes. The every-minute timer skips the database unless a release is due (it keeps the next due time in KV), so Neon can sleep |
| Resend (email) | Free 3,000 emails/month, 100/day | Invitations and password resets | Yes, once the 3 DNS records for `crumblabs.app` are added. Until then emails appear in the API's Workers Logs instead |
| GitHub Actions | Private repos: 2,000 minutes/month free | About 5 minutes per deploy | Yes |

Limits on the test setup: Neon's free restore window is 6 hours, not the 24-hour target. The
hand-run Database backup workflow covers the gap. Neon's sleeping database adds about a second to
the first dashboard request after a quiet spell. Guests never notice, because menus are served from
KV and R2.

## What Omar does (about 30 minutes, once)

1. **Cloudflare**: sign up at dash.cloudflare.com, then Workers & Pages → Plans → **Workers Paid**
   ($5/month, card needed). Also open R2 once and accept its terms.
2. **Cloudflare API token**: My Profile → API Tokens → Create → template **"Edit Cloudflare
   Workers"**, add the permission *Account → Hyperdrive → Edit*, limit it to this account. Copy the
   token and the **Account ID** (right side of the account home page).
3. **Neon**: sign up at console.neon.tech (Free). New project `menu-manager-test`, Postgres 17,
   region **AWS Europe Central 1 (Frankfurt)**, only the "Postgres database" service switched on
   (no Object storage, Functions, AI gateway or Neon Auth). Skip Neon's CLI onboarding steps
   (`neon link`, `neon.ts`, `neon deploy`): the app only needs the database. Connect → turn **off** "Connection pooling" → copy
   the connection string.
4. **GitHub**: repository Settings → Environments → New environment **`staging`**. Add three
   secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL` (the Neon string). Never
   paste them in chat.
5. **Actions → "Create Cloudflare resources" → Run workflow** (staging). It creates the database
   tables in Neon, then the KV namespace, R2 bucket and Hyperdrive config, and prints their ids. Paste that printed summary in the
   project thread (the ids aren't secret). Claude commits them into the `wrangler.toml` files.
6. Say **go** in the project thread. Then **Actions → Deploy → Run workflow** (staging, migrate
   ticked, all Workers).
7. Add a GitHub environment **variable** `APP_BASE_URL` = the dashboard address the deploy printed
   (`https://menu-dashboard-staging.<sub>.workers.dev`), then **Actions → "Create the first super
   admin"** with your email. Open the link in the run summary to set your password.

Optional: `ANTHROPIC_API_KEY` for PDF and photo imports
(`npx wrangler secret put ANTHROPIC_API_KEY -c apps/api/wrangler.toml --env staging`, or ask Claude
to add a step for it). Spreadsheet imports work without it.

## Addresses

- Staff dashboard: `https://admin-test.crumblabs.app`
- Guest menus (QR links): `https://menu-test.crumblabs.app/m/<token>`

These need the `crumblabs.app` zone on the same Cloudflare account (Omar, 3 October 2026). The
workers.dev addresses (`menu-dashboard-staging.<sub>.workers.dev`, `menu-guest-staging.<sub>.workers.dev`)
keep working. `admin.`/`menu.crumblabs.app` are kept for production (see the go-live checklist).

## Switching analytics on (done for staging)

1. Omar switches on **Analytics Engine** once for the account (Storage & databases → Analytics
   Engine). Without it Cloudflare refuses the guest menu's `MENUS_SERVED` binding.
2. Actions → Deploy → staging, Workers **analytics**. That run creates the `menu-analytics-staging`
   queue, deploys the analytics service (rollup every 5 minutes), sets a fresh `INGEST_TOKEN` on it
   and on the guest menu, and redeploys the guest menu with `ANALYTICS = "on"`. Re-running it is
   safe; it just picks a new token.
3. The API token needs *Account → Queues → Edit* if the "Edit Cloudflare Workers" template doesn't
   already include it (the run fails at the queue step if not).
