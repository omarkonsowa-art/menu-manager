# Deploying

Nothing here has been run yet: there are no Cloudflare or Neon accounts. This is the plan and the
tooling, ready for when Omar approves going live. Deploys only ever start by hand (Actions → Deploy).

## What runs where

| Piece | Runs on | Address (proposed) | Config |
| --- | --- | --- | --- |
| Guest menu | Cloudflare Worker `menu-guest`, reads KV + R2 only | `menu.crumblabs.app/m/:token` | `apps/guest/wrangler.toml` |
| Staff dashboard | Cloudflare Worker `menu-dashboard`, static files from `apps/dashboard/dist` | `admin.crumblabs.app` | `apps/dashboard/wrangler.toml` |
| Dispatcher Console (Crumb Dispatch) | The same `menu-dashboard` Worker on a second custom domain; on a `dispatch*` host the app shows only the console. Same accounts, but people sign in there separately (sign-in cookies belong to one host); users and permissions stay on the dashboard | `dispatch.crumblabs.app` (staging `dispatch-test.crumblabs.app`) | `apps/dashboard/wrangler.toml` |
| Management API | Cloudflare Worker `menu-api`, no public route; the dashboard forwards `/api/*` to it | `admin.crumblabs.app/api` | `apps/api/wrangler.toml` |
| Dispatch live updates | Cloudflare Worker `dispatch-live` with Durable Objects, no public route; only the API reaches it (`DISPATCH_LIVE` binding), after checking who may listen | `admin.crumblabs.app/api/dispatch/branches/:id/live` (WebSocket) | `apps/dispatch-live/wrangler.toml` |
| Database | Neon Postgres, Frankfurt (`aws-eu-central-1`), reached through Cloudflare Hyperdrive | none | [database.md](database.md) |
| Email | Resend, EU region, sender `no-reply@crumblabs.app` | none | [secrets.md](secrets.md) |

Staging is the same with `-staging` names, its own KV, R2 bucket, Hyperdrive and Neon database, so
nothing in staging touches real menus. It is also the **cheap test setup** (Omar, 2026-10-03: "the
cheapest option, just to test"): it runs on free `*.workers.dev` addresses, so no domain or DNS
change is needed. Step by step, with what fits the free plans: [test-setup.md](test-setup.md).

`tests/deploy-workers.test.ts` runs the API Worker exactly as `wrangler deploy` bundles it, in the
Workers runtime, against Postgres over a real connection through a Hyperdrive binding: it migrates,
signs in, imports the test spreadsheet, publishes, and checks the guest Worker serves the menu.

## First-time setup (once, by whoever holds the accounts)

1. **Cloudflare**: create the account, add `crumblabs.app` as a zone (or delegate only the
   subdomains), take the Workers paid plan.
2. Create, for staging and for production:
   - a KV namespace: `npx wrangler kv namespace create menu-kv-staging` (and `menu-kv`);
   - an R2 bucket in the EU: `npx wrangler r2 bucket create menu-snapshots-staging --jurisdiction eu`
     (and `menu-snapshots`);
   - a Hyperdrive config pointing at Neon (step 3): `npx wrangler hyperdrive create menu-db-staging --connection-string "<direct URL>"`.
   Put each id printed into the `REPLACE_WITH_…` places in the three `wrangler.toml` files and commit.
   The Deploy workflow refuses to run while any placeholder is left.
3. **Neon**: follow [database.md](database.md) to create the project and the staging branch.
4. **Secrets**: set each one listed in [secrets.md](secrets.md).
5. **GitHub**: create environments `staging` and `production` (Settings → Environments), give
   `production` Omar as required reviewer, and add `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   and `DATABASE_URL` to each.
6. Run **Actions → Deploy** for staging, then create the first super admin (database.md, step 5).

## Every deploy

Actions → Deploy → pick the environment, whether to migrate, and which Workers. It typechecks,
runs the tests, migrates if asked, then deploys the API, the dashboard and the guest menu in that
order. Production waits for Omar's approval in GitHub before it starts. Rolling back: re-run the
workflow on the previous commit, or `npx wrangler rollback --env production -c apps/<app>/wrangler.toml`.
Migrations only add; a bad one is fixed with a new migration, never by editing an applied one.

**Timers.** The API Worker runs every minute (`crons` in `apps/api/wrangler.toml`) to publish
scheduled releases that are due; repeat runs are safe. Every 30 minutes the same timer loads each
live branch's menu and records whether it is up (the uptime check), emailing the super admins when
a menu goes down and when it is back. Without it, scheduled releases are saved but
never go live. Once a day (01:30 UTC) the same Worker purges organizations whose scheduled
deletion has come. The analytics service's 5-minute rollup stays off until analytics is approved;
when it runs, it also removes the raw analytics of purged organizations (events, IPs, quarantined
payloads and search terms), once each.

## Not covered yet

- Analytics: the guest menu deploys with `ANALYTICS = "off"` in both environments, so nothing
  analytics-related is deployed by "all". The analytics service (`apps/analytics/wrangler.toml`,
  Worker `menu-analytics`) ships separately with the Deploy workflow's "analytics" choice; its
  5-minute cron, the `menu-analytics` queue and the guest's queue and `INGEST` bindings are added
  when analytics is switched on (go-live checklist).
- Dish photos (Cloudflare Images or R2) are not built yet.

See also: [backups and recovery](backups.md), [go-live checklist](go-live.md) and [pilot running cost](cost.md).
