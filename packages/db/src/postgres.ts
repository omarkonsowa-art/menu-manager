import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import * as schema from "./schema";
import type { Db } from "./index";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * A real Postgres (Neon in production) from Node: the migration and admin scripts use this.
 * Use Neon's direct connection string here, not the pooled one, so migrations run in one session.
 */
export async function connectPostgres(url: string): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return { db: drizzle(client, { schema }) as unknown as Db, close: () => client.end() };
}

/** Applies every migration in packages/db/migrations not yet recorded in drizzle.__drizzle_migrations. Safe to re-run. */
export async function migratePostgres(url: string): Promise<void> {
  const { db, close } = await connectPostgres(url);
  try {
    await migrate(db as never, { migrationsFolder });
  } finally {
    await close();
  }
}
