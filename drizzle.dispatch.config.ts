import { defineConfig } from "drizzle-kit";
// Crumb Dispatch's own migration sequence (npm run db:generate:dispatch). Menu/Core: drizzle.config.ts.
export default defineConfig({ dialect: "postgresql", schema: "./packages/db/src/dispatch-schema.ts", out: "./packages/db/migrations-dispatch" });
