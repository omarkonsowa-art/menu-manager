import { startCollector, type CollectorApi } from "./collector";

declare global {
  interface Window {
    __menuAnalytics?: CollectorApi;
    __menuAnalyticsEndpoint?: string;
  }
}

/** Script-tag entry: starts the collector once the menu has rendered. */
const start = () => {
  try {
    window.__menuAnalytics = startCollector({ endpoint: window.__menuAnalyticsEndpoint ?? "/a/events" });
  } catch {
    // Analytics must never break the menu.
  }
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
else start();
