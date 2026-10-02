import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dashboard calls the API on the same origin (/api), so the session cookie just works.
// Locally Vite forwards /api to the API server; in production the same Worker route serves both.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": process.env.API_URL ?? "http://localhost:8788" },
  },
});
