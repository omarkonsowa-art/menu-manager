import { migratePostgres } from "@menu/db/postgres";

/**
 * Applies the database migrations to the Postgres in DATABASE_URL (Neon's direct, unpooled URL).
 *   DATABASE_URL=postgres://… npm run db:migrate
 * Already-applied migrations are skipped, so running it twice is harmless.
 * See docs/deploy/database.md before running it against production.
 */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to the database's direct connection string.");
  process.exit(1);
}
const host = new URL(url).host;
console.log(`Migrating ${host} …`);
await migratePostgres(url);
console.log("Done: the database is on the latest migration.");
