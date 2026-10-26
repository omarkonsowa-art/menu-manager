import { describe, expect, it } from "vitest";
import { adminUrl, dispatchUrl, isDispatchHost } from "../apps/dashboard/src/hosts";

/** The Dispatcher Console's own address beside the dashboard (dispatch.crumblabs.app beside admin.crumblabs.app). */
const at = (host: string) => ({ protocol: "https:", host });

describe("Dispatcher Console host", () => {
  it("knows the console's own addresses", () => {
    expect(isDispatchHost("dispatch.crumblabs.app")).toBe(true);
    expect(isDispatchHost("dispatch-test.crumblabs.app")).toBe(true);
    expect(isDispatchHost("dispatch.localhost")).toBe(true);
    expect(isDispatchHost("admin.crumblabs.app")).toBe(false);
    expect(isDispatchHost("menu-dashboard-staging.example.workers.dev")).toBe(false);
  });

  it("links the dashboard to the console of the same environment", () => {
    expect(dispatchUrl("/branches/b1", at("admin.crumblabs.app"))).toBe("https://dispatch.crumblabs.app/branches/b1");
    expect(dispatchUrl("/branches/b1", at("admin-test.crumblabs.app"))).toBe("https://dispatch-test.crumblabs.app/branches/b1");
    // Local runs and workers.dev keep the console inside the dashboard.
    expect(dispatchUrl("/branches/b1", at("localhost:5173"))).toBeNull();
    expect(dispatchUrl("/branches/b1", at("menu-dashboard-staging.example.workers.dev"))).toBeNull();
  });

  it("links the console back to the dashboard for users and permissions", () => {
    expect(adminUrl("/team", at("dispatch.crumblabs.app"))).toBe("https://admin.crumblabs.app/team");
    expect(adminUrl("/team", at("dispatch-test.crumblabs.app"))).toBe("https://admin-test.crumblabs.app/team");
    expect(adminUrl("/team", at("dispatch.localhost:5173"))).toBe("https://localhost:5173/team");
  });
});
