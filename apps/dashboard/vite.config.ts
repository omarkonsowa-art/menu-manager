import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { bundleClient } from "../guest/build";

// The dashboard calls the API on the same origin (/api), so the session cookie just works.
// Locally Vite forwards /api to the API server; in production the same Worker route serves both.
// Menu previews draw the guest page with the same browser script guests get, bundled here as the
// guest worker bundles it.
export default defineConfig(async () => ({
  plugins: [react()],
  define: { __CLIENT_JS__: JSON.stringify(await bundleClient()) },
  server: {
    port: 5173,
    proxy: { "/api": process.env.API_URL ?? "http://localhost:8788" },
  },
}));
