import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import * as schema from "./all-schema";
import type { Db } from "./index";
import { migrationSets } from "./migration-sets";

/** Local Postgres (PGlite) for development and tests. dataDir undefined = in memory. */
export async function createLocalDb(dataDir?: string): Promise<{ db: Db; close: () => Promise<void> }> {
  // A fresh clone has no .data/ yet, and PGlite only creates the last folder of the path.
  if (dataDir) mkdirSync(dirname(dataDir), { recursive: true });
  const client = new PGlite(dataDir);
  const db = drizzle(client, { schema });
  for (const { migrationsFolder, migrationsTable } of migrationSets) await migrate(db, { migrationsFolder, migrationsTable });
  return { db: db as unknown as Db, close: () => client.close() };
}
