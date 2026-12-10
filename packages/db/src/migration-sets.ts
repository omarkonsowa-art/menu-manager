import { fileURLToPath } from "node:url";

/*
 * One migration sequence per project, each with its own drizzle bookkeeping table, so projects
 * working at the same time never renumber each other's migrations. They run in this order on every
 * deploy and in tests: Menu/Core first, because module tables may reference Core tables (never the
 * other way round). A new module adds a folder, a drizzle config and a line here.
 */
export const migrationSets = [
  // Menu and Core (packages/db/src/schema.ts, drizzle.config.ts). It also holds Dispatch's first
  // migrations, 0029 and 0031–0033, from before Dispatch had a sequence of its own.
  { name: "core", migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)), migrationsTable: "__drizzle_migrations" },
  // Crumb Dispatch (packages/db/src/dispatch-schema.ts, drizzle.dispatch.config.ts).
  { name: "dispatch", migrationsFolder: fileURLToPath(new URL("../migrations-dispatch", import.meta.url)), migrationsTable: "__drizzle_migrations_dispatch" },
  // Crumb Loyalty (packages/db/src/loyalty-schema.ts, drizzle.loyalty.config.ts).
  { name: "loyalty", migrationsFolder: fileURLToPath(new URL("../migrations-loyalty", import.meta.url)), migrationsTable: "__drizzle_migrations_loyalty" },
] as const;
