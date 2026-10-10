import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema";
import type { Db } from "./index";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/** Local Postgres (PGlite) for development and tests. dataDir undefined = in memory. */
export async function createLocalDb(dataDir?: string): Promise<{ db: Db; close: () => Promise<void> }> {
  // A fresh clone has no .data/ yet, and PGlite only creates the last folder of the path.
  if (dataDir) mkdirSync(dirname(dataDir), { recursive: true });
  const client = new PGlite(dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}
