import { defineConfig } from "vitest/config";
// Timing tests (*.perf.test.ts) measure on a throttled CPU, so they run alone with `npm run test:perf`:
// sharing the machine with the rest of the suite slows them by contention, not by anything in the page.
export default defineConfig({ test: { include: ["packages/*/src/**/*.test.ts", "tests/**/*.test.ts"], exclude: ["**/node_modules/**", "**/*.perf.test.ts"], testTimeout: 60000, hookTimeout: 60000 } });
