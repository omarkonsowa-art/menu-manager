import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The tracking page calls the API on the same origin (/api/track). Locally Vite forwards /api to
// the API server (with WebSockets); deployed, worker.ts hands /api/track/* to the API Worker.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5175,
    proxy: { "/api": { target: process.env.API_URL ?? "http://localhost:8788", ws: true } },
  },
});
