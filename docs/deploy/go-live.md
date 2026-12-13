# Go-live checklist

Each line needs the named person's say-so. Nothing is switched on by default.

## Legal and privacy
- [ ] **Hosting decision** (Omar, with an Egyptian lawyer): Frankfurt plus Egypt's PDPL cross-border
      transfer licence, or the split with staff accounts, raw analytics and IP addresses in Egypt.
- [ ] **PDPL licence** applied for, and granted if the Frankfurt route is chosen, before real staff
      or guest data is stored.
- [ ] **Privacy notice** final: privacy contact email filled in, lawyer has reviewed it, Arabic and
      English both published at the guest page's Privacy link.
- [ ] Data processing terms accepted with Cloudflare, Neon, Resend and Anthropic.

## Accounts and DNS
- [ ] Cloudflare account, Neon project and GitHub environments set up (README, "First-time setup").
- [ ] `crumblabs.app` (or the chosen domain) on Cloudflare, with `menu.` and `admin.` (and the
      `-staging` pair) attached as Worker custom domains.
- [ ] Resend domain verified: the 3 DNS records (DKIM, SPF, MX for bounces) added and showing
      "Verified"; `RESEND_API_KEY` set. Send one test invitation to Omar on staging.
- [ ] `ANTHROPIC_API_KEY` set if PDF and photo imports are wanted at launch.

## Staging rehearsal
- [ ] Deploy to staging, create a super admin, create the organization and two Owners, import the
      real menu, publish two branches, open each QR link on an Android and an iPhone.
- [ ] Time the menu on a phone over mobile data (target: 2 s typical, 3 s at worst).

- [ ] Backups: set `BACKUP_PASSPHRASE`, run the Database backup workflow by hand, and do the restore
      drill on staging ([backups.md](backups.md)). The daily schedule (08:00 Cairo) is on.

## Production
- [ ] Deploy to production (Omar approves the run in GitHub), create Omar's super admin account.
- [ ] Create the organization and Owners, import and publish the pilot branches' menus.
- [ ] Print the QR codes and scan each one in the branch.

## Analytics (only after the privacy notice is final)
- [ ] Fill in the privacy notice details as guest Worker variables (`PRIVACY_CONTROLLER_EN/_AR`,
      `PRIVACY_EMAIL`, `PRIVACY_PROVIDERS_EN/_AR`); until then the notice shows placeholders.
Omar switched guest analytics on for production on 13 December 2026, before the lawyer's review.
The config below is done; the first production deploy after it must use the Deploy workflow's
`analytics` choice (it creates the queue and the analytics Worker and sets `INGEST_TOKEN`).
- [x] Analytics service (`apps/analytics/wrangler.toml`, Worker `menu-analytics`): set its Hyperdrive
      id and `INGEST_TOKEN` (same value as the guest's), turn on its `0 * * * *` cron, deploy it.
      Its tables are created on first use by the service, not by `db:migrate`.
- [x] Create the `menu-analytics` queue and add the queue and `INGEST` bindings under
      `[env.production]` in `apps/guest/wrangler.toml`.
- [x] Set `ANALYTICS = "on"` in `apps/guest/wrangler.toml` for production and redeploy the guest menu.
- [ ] Check staff phones are excluded and the first day's figures appear the next morning.
- [x] Uptime checks (Omar, 10 October 2026): every 30 minutes (5 kept the free database awake) from the API Worker's timer, results on
      the Running costs and reliability page, email to the super admins when a menu fails two checks
      in a row and when it is back. It runs on Cloudflare, so for a Cloudflare-wide outage add one
      free outside monitor (for example UptimeRobot, 5-minute checks) on one production menu link.
- [ ] No load test against the live (production) menu without Omar's go-ahead; staging is approved.
