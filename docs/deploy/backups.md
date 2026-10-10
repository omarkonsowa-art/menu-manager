# Backups and recovery

Targets (PRD section 15): lose at most **24 hours** of dashboard data (RPO) and be back within
**4 hours** (RTO), with daily backups and a restore that has actually been tested.

## What protects what

| Data | Where it lives | If it is lost |
| --- | --- | --- |
| Live guest menus | Published snapshots in R2 and the current-menu pointer in KV | Guests keep reading menus even while the database or API is down. Nothing to restore. |
| Catalog, branches, staff accounts, history, audit | Neon Postgres | Neon point-in-time restore (minutes ago to the plan's history window), else the daily backup |
| Analytics | Neon Postgres (raw events 24 months, daily totals kept) | Same as above. Raw IP addresses are **not** in backups (30-day security data only). |
| Code and settings | GitHub, `wrangler.toml` files | Redeploy with the Deploy workflow |

Two layers for the database:

1. **Neon's point-in-time history.** Restores to any second inside the plan's window (check the
   plan; the entry paid plan keeps days, not weeks). Fastest fix for a bad migration or a mistaken
   bulk change.
2. **Daily encrypted dump** (`.github/workflows/backup.yml`). A `pg_dump` encrypted with
   `BACKUP_PASSPHRASE`, kept 35 days as a private GitHub artifact, independent of Neon. Runs every day at
   08:00 Cairo time for staging and production (Omar, 10 October 2026), and by hand from the
   Actions tab. An environment without `DATABASE_URL` is skipped; one without
   `BACKUP_PASSPHRASE` fails, and GitHub emails the failure.

Keep `BACKUP_PASSPHRASE` in the password manager as well as in GitHub: without it the dumps are
useless.

## Restore with Neon (most cases)

1. Neon console → the project → **Branches → Restore**. Pick the time just before the problem.
   Neon keeps the replaced state as a backup branch, so this can itself be undone.
2. Nothing in Cloudflare changes: Hyperdrive points at the same branch.
3. Check the dashboard signs in and the last publish is listed. Guest menus were never affected.

## Restore from a daily dump

1. Actions → Database backup → the run → download the artifact.
2. Decrypt and restore into a **new** Neon branch first, never straight over production:
   ```sh
   gpg --batch --passphrase "$BACKUP_PASSPHRASE" -d menu-db-production-….dump.gpg > menu.dump
   pg_restore --no-owner --no-privileges -d "<new branch direct URL>" menu.dump
   DATABASE_URL="<new branch direct URL>" npm run db:migrate   # applies anything newer than the dump
   ```
3. Check row counts (organizations, branches, products, users) and sign in against it on staging.
4. Make it production: in Neon, set the restored branch as the project's default branch (or
   point `menu-db`'s Hyperdrive at its URL with `wrangler hyperdrive update`), then redeploy the API.

## Restore drill (before go-live, then every quarter)

Run the "Restore from a daily dump" steps against **staging**, time them, and note the result in
the go-live checklist. The drill passes when staging works on the restored data in under 4 hours
end to end.
