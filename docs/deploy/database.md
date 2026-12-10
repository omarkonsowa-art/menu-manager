# Database runbook (Neon, Frankfurt)

The database has one migration sequence per project, each in its own folder with its own
bookkeeping table (list: `packages/db/src/migration-sets.ts`):

| Project | Tables in | Migrations in | Generate with | Recorded in |
| --- | --- | --- | --- | --- |
| Menu and Core | `packages/db/src/schema.ts` | `packages/db/migrations` | `npm run db:generate` | `drizzle.__drizzle_migrations` |
| Dispatch | `packages/db/src/dispatch-schema.ts` | `packages/db/migrations-dispatch` | `npm run db:generate:dispatch` | `drizzle.__drizzle_migrations_dispatch` |
| Loyalty | `packages/db/src/loyalty-schema.ts` | `packages/db/migrations-loyalty` | `npm run db:generate:loyalty` | `drizzle.__drizzle_migrations_loyalty` |

`npm run db:migrate` applies every sequence in that order, Menu/Core first, and skips what is
already applied. The same migrations run on the local database (PGlite) and in every test.
Dispatch's first migrations (0029, 0031–0033) are in the Menu/Core folder from before the split;
0035 there and 0000 in the Dispatch folder handed its tables over without changing the database.

### Several projects adding migrations at once

Each project only adds files to its own folder, so Menu/Core and Dispatch can merge migrations in
any order without touching each other's. Two rules keep that true:

- A project's tables live only in its own schema file. Module tables may reference Core tables;
  Core and Menu tables never reference a module's (Core migrations run first).
- A change to Core that a module needs (a new Core column, say) is a Menu/Core migration, made in a
  Core PR. The module's PR then uses it once that has merged.

Inside one folder, two PRs that each add a migration still touch the same `meta/_journal.json`,
and drizzle only runs a migration whose time (`when`) is later than the last one applied in that
folder, so one merged with an older time than one already deployed would be **skipped silently**.
So when two branches of the same project both add one, whoever merges second:

1. Rebases (or resets) the branch on the latest `main`.
2. Deletes their migration's `.sql`, its `meta/NNNN_snapshot.json` and its journal entry.
3. Regenerates it with the project's command (`-- --name <name>`; add `--custom` and paste the SQL
   back in for a hand-written one). It gets the next number and a fresh time.
4. Runs the tests and pushes.

`tests/migrations-order.test.ts` fails CI when a migration's number, time or snapshot chain is out
of order in any folder, or when a table sits in the wrong project's schema file.

A new module (Pack, POS…) gets the same setup: a `<module>-schema.ts`, a
`migrations-<module>` folder with an empty baseline, a `drizzle.<module>.config.ts`, an npm script
and a line in `migration-sets.ts`.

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
DATABASE_URL="<production direct URL>" APP_BASE_URL="https://admin.crumblabs.app" \
  npm run admin:create -- omar@example.com "Omar Konsowa"
```

It prints a one-time link (valid 7 days) to set the password. It also emails it only if
`RESEND_API_KEY` and `EMAIL_FROM` are set in the shell.

## 6. Backups beyond Neon

Weekly, or before anything risky: `pg_dump "<direct URL>" -Fc -f menu-$(date +%F).dump`, stored
somewhere outside Neon. Restore into a fresh branch with `pg_restore` to check the dump works.
