import { defineConfig } from "drizzle-kit";
// Crumb Loyalty's own migration sequence (npm run db:generate:loyalty). Menu/Core: drizzle.config.ts.
export default defineConfig({ dialect: "postgresql", schema: "./packages/db/src/loyalty-schema.ts", out: "./packages/db/migrations-loyalty" });
