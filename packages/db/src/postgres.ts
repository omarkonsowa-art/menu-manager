import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as schema from "./all-schema";
import type { Db } from "./index";
import { migrationSets } from "./migration-sets";

/**
 * A real Postgres (Neon in production) from Node: the migration and admin scripts use this.
 * Use Neon's direct connection string here, not the pooled one, so migrations run in one session.
 */
export async function connectPostgres(url: string): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return { db: drizzle(client, { schema }) as unknown as Db, close: () => client.end() };
}

/**
 * Applies every migration not yet recorded, one sequence at a time (see migration-sets.ts): each
 * folder keeps its own table in the drizzle schema, e.g. drizzle.__drizzle_migrations for Menu/Core.
 * Safe to re-run.
 */
export async function migratePostgres(url: string): Promise<void> {
  const { db, close } = await connectPostgres(url);
  try {
    for (const { migrationsFolder, migrationsTable } of migrationSets) await migrate(db as never, { migrationsFolder, migrationsTable });
  } finally {
    await close();
  }
}
