import { describe, expect, it } from "vitest";
import type { DispatchDriver } from "../apps/dashboard/src/pages/dispatchModel";
import { cashTone, driverRows, localMidnight, type CodExposure } from "../apps/dashboard/src/pages/dispatchDrivers";

/** The console's Drivers page: who's working first, and cash against the limit (vault: specs/Crumb Dispatch console layout, section 13). */
const driver = (id: string, name: string, status: DispatchDriver["status"]) => ({ driver: { id }, name, status }) as unknown as DispatchDriver;
const cod = (driverId: string, exposure: number, limit: number | null): CodExposure => ({ driverId, shiftId: "s", limit, held: exposure, pending: 0, exposure, headroom: limit == null ? null : limit - exposure });

describe("Drivers page", () => {
  it("lists drivers on the road first, then waiting, on break and off shift, by name within each", () => {
    const rows = driverRows([driver("a", "Zed", "unavailable"), driver("b", "Omar", "on_break"), driver("c", "Karim", "available"), driver("d", "Ahmed", "available"), driver("e", "Sami", "on_run")], [{ driverId: "c", delivered: 3, avgMinutes: 28, onTimePct: 100 }], [cod("e", 500, 1000)]);
    expect(rows.map((r) => r.live.name)).toEqual(["Sami", "Ahmed", "Karim", "Omar", "Zed"]);
    expect(rows.find((r) => r.live.name === "Karim")!.day).toMatchObject({ delivered: 3 });
    expect(rows.find((r) => r.live.name === "Sami")!.cod).toMatchObject({ held: 500 });
    expect(rows.find((r) => r.live.name === "Zed")).toMatchObject({ day: null, cod: null });
  });

  it("warns as cash nears the limit and flags it over", () => {
    expect(cashTone(cod("a", 500, 1000))).toBeNull();
    expect(cashTone(cod("a", 800, 1000))).toBe("warn");
    expect(cashTone(cod("a", 1200, 1000))).toBe("danger");
    expect(cashTone(cod("a", 99999, null))).toBeNull();
    expect(cashTone(null)).toBeNull();
  });

  it("counts today from the dispatcher's own midnight", () => {
    const m = localMidnight(new Date(2026, 9, 27, 15, 30));
    expect([m.getFullYear(), m.getMonth(), m.getDate(), m.getHours(), m.getMinutes()]).toEqual([2026, 9, 27, 0, 0]);
  });
});
