import { defineConfig } from "vitest/config";
/** Timing tests only, one file at a time, nothing else running beside them. */
export default defineConfig({ test: { include: ["tests/**/*.perf.test.ts"], fileParallelism: false, testTimeout: 180000, hookTimeout: 120000 } });
