import { describe, expect, it } from "vitest";
import { phoneKey } from "../apps/api/src/orders";
import { whatsAppUrl } from "../apps/dispatch-driver/src/RunScreen";

describe("driver app WhatsApp link", () => {
  it("adds Egypt's country code to a local number", () => {
    expect(whatsAppUrl("0100 555 1234")).toBe("https://wa.me/201005551234");
  });
  it("keeps an international number as digits", () => {
    expect(whatsAppUrl("+20 100 555 1234")).toBe("https://wa.me/201005551234");
    expect(whatsAppUrl("00966501234567")).toBe("https://wa.me/966501234567");
  });
  it("offers nothing without a usable phone", () => {
    expect(whatsAppUrl(null)).toBeNull();
    expect(whatsAppUrl("123")).toBeNull();
  });
  it("matches the order side's phone key", () => {
    for (const p of ["0100 555 1234", "+201005551234", "00201005551234", "01234567890"]) expect(whatsAppUrl(p)).toBe(`https://wa.me/${phoneKey(p)}`);
  });
});
