import { describe, expect, it } from "vitest";
import { ID_PREFIXES, capabilitiesForModules, isIdOf, kindOf, makeEvent, moduleOfCapability, newId, resolveSetting } from "@crumb/core";
import { CAPABILITIES } from "../apps/api/src/auth/capabilities";

describe("ids", () => {
  it("makes prefixed ids and reads their kind back", () => {
    const id = newId("order");
    expect(id).toMatch(/^ord_[a-z2-9]{16}$/);
    expect(kindOf(id)).toBe("order");
    expect(isIdOf("order", id)).toBe(true);
    expect(isIdOf("customer", id)).toBe(false);
    expect(kindOf("nope")).toBeNull();
  });
  it("gives every entity its own prefix", () => {
    const prefixes = Object.values(ID_PREFIXES);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
  it("keeps the prefixes the menu already stores", () => {
    expect([ID_PREFIXES.organization, ID_PREFIXES.brand, ID_PREFIXES.branch, ID_PREFIXES.item, ID_PREFIXES.user]).toEqual(["org", "brd", "brn", "prd", "usr"]);
  });
});

describe("events", () => {
  const org = newId("organization");
  it("fills in id, time and empty parts", () => {
    const e = makeEvent({ type: "PRICE_CHANGED", organizationId: org, entityId: newId("item"), source: "menu", actor: { kind: "user", id: newId("user") }, before: { price: 100 }, after: { price: 120 } }, new Date("2026-10-22T00:00:00Z"));
    expect(e.id).toMatch(/^evt_/);
    expect(e.occurredAt).toBe("2026-10-22T00:00:00.000Z");
    expect(e.branchId).toBeNull();
    expect(e.after).toEqual({ price: 120 });
  });
  it("refuses events that couldn't be traced", () => {
    const base = { type: "ORDER_CREATED" as const, organizationId: org, entityId: newId("order"), source: "core" as const, actor: { kind: "integration" as const, id: "foodics" } };
    expect(() => makeEvent({ ...base, organizationId: "brd_x" })).toThrow();
    expect(() => makeEvent({ ...base, entityId: "x" })).toThrow();
    expect(() => makeEvent({ ...base, actor: { kind: "system", id: "" } })).toThrow();
    expect(() => makeEvent({ ...base, type: "MADE_UP" as never })).toThrow();
  });
});

describe("modules", () => {
  it("files every capability under core, menu, dispatch or loyalty", () => {
    for (const c of Object.keys(CAPABILITIES)) expect(["core", "menu", "dispatch", "loyalty"]).toContain(moduleOfCapability(c));
    expect(moduleOfCapability("loyalty.manage")).toBe("loyalty");
    expect(moduleOfCapability("access.grant")).toBe("core");
    expect(moduleOfCapability("menu.edit")).toBe("menu");
    expect(moduleOfCapability("dispatch.assign")).toBe("dispatch");
  });
  it("offers only the capabilities of active modules", () => {
    const all = ["access.grant", "catalog.edit", "dispatch.assign"];
    expect(capabilitiesForModules(all, ["menu"])).toEqual(["access.grant", "catalog.edit"]);
    expect(capabilitiesForModules(all, ["dispatch"])).toEqual(["access.grant", "dispatch.assign"]);
  });
});

describe("settings inheritance", () => {
  const now = new Date("2026-10-22T12:00:00Z");
  it("falls back to the default", () => {
    expect(resolveSetting(14, [], "branch", now)).toEqual({ value: 14, from: "default", state: "default" });
  });
  it("inherits the nearest higher level", () => {
    const r = resolveSetting(14, [{ level: "organization", value: 14 }, { level: "brand", value: 30 }], "branch", now);
    expect(r).toEqual({ value: 30, from: "brand", state: "inherited" });
  });
  it("shows a branch's own value as overridden or temporary", () => {
    expect(resolveSetting(14, [{ level: "brand", value: 30 }, { level: "branch", value: 40 }], "branch", now).state).toBe("overridden");
    expect(resolveSetting(14, [{ level: "brand", value: 30 }, { level: "branch", value: 45, until: "2026-10-23T00:00:00Z" }], "branch", now)).toEqual({ value: 45, from: "branch", state: "temporary" });
  });
  it("ignores expired temporary overrides and levels below the one viewed", () => {
    const values = [{ level: "brand" as const, value: 30 }, { level: "branch" as const, value: 45, until: "2026-10-22T11:00:00Z" }];
    expect(resolveSetting(14, values, "branch", now).value).toBe(30);
    expect(resolveSetting(14, [{ level: "branch", value: 45 }], "brand", now).state).toBe("default");
  });
});
