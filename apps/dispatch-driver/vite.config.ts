import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The driver app calls the API on the same origin (/api), so its sign-in cookie just works.
// Locally Vite forwards /api to the API server; deployed, worker.ts hands /api/* to the API Worker.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    proxy: { "/api": process.env.API_URL ?? "http://localhost:8788" },
  },
});
