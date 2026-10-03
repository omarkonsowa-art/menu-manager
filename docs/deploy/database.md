# Database runbook (Neon, Frankfurt)

The schema lives in `packages/db/src/schema.ts`; migrations are SQL files in
`packages/db/migrations`, generated with `npm run db:generate` and applied in order by
`npm run db:migrate`, which records each one in `drizzle.__drizzle_migrations` and skips those
already applied. The same migrations run on the local database (PGlite) and in every test.

## 1. Create the project

- Neon console → New project. Name `menu-manager`, Postgres 17, region **AWS Europe Central 1
  (Frankfurt)**. The hosting decision (Frankfurt with Egypt's PDPL cross-border licence, or a split
  with some data in Egypt) is still open: don't put real staff or guest data in it until it is made.
- The default branch `main` is production. Create a branch `staging` from it.
- For each branch, copy two connection strings from "Connect": the **direct** one (host without
  `-pooler`) and keep `sslmode=require`. Hyperdrive and the migration script both use the direct
  one; Hyperdrive does its own pooling.

## 2. Point Cloudflare at it

`npx wrangler hyperdrive create menu-db --connection-string "<production direct URL>"` (and
`menu-db-staging` with the staging URL). Put the ids into `apps/api/wrangler.toml`.

## 3. Migrate

Normally the Deploy workflow does this (the "Apply database migrations first" box). By hand:

```sh
DATABASE_URL="<direct URL>" npm run db:migrate
```

Before migrating **production**:

1. Run the same deploy on staging first and check the dashboard works.
2. Read the new SQL files in the PR. Anything that drops or rewrites a column needs a plan for the
   data in it and Omar's say-so.
3. Neon keeps point-in-time history (restore window depends on the plan). Note the time just
   before migrating; restoring is "Branches → Restore" to that time.
4. Migrate, then deploy the API in the same run, so the code and the schema change together.
   Migrations should only add things, so the old API keeps working against the new schema for the
   minute between the two steps.

## 4. Analytics tables

The analytics tables (events, quarantine, IP addresses, rollups) are created by the analytics
service on first use, partitioned by month, not by these migrations. Raw events are the part that
grows: roughly 25 rows per menu visit. Keep an eye on storage in Neon's dashboard.

## 5. First super admin

Once, after the first production migration:

```sh
DATABASE_URL="<production direct URL>" APP_BASE_URL="https://admin.thefoodgallery.biz" \
  npm run admin:create -- omar@example.com "Omar Konsowa"
```

It prints a one-time link (valid 7 days) to set the password. It also emails it only if
`RESEND_API_KEY` and `EMAIL_FROM` are set in the shell.

## 6. Backups beyond Neon

Weekly, or before anything risky: `pg_dump "<direct URL>" -Fc -f menu-$(date +%F).dump`, stored
somewhere outside Neon. Restore into a fresh branch with `pg_restore` to check the dump works.
