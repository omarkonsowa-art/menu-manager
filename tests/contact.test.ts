import { describe, expect, it } from "vitest";
import { contactProblems, normalizeSocial, shownLinks } from "@menu/core";

describe("contact links", () => {
  it("turns what staff type into working links", () => {
    expect(normalizeSocial("instagram", "@seekh.mashwy")).toBe("https://www.instagram.com/seekh.mashwy");
    expect(normalizeSocial("instagram", "instagram.com/seekh")).toBe("https://instagram.com/seekh");
    expect(normalizeSocial("tiktok", "seekh")).toBe("https://www.tiktok.com/@seekh");
    expect(normalizeSocial("facebook", "http://facebook.com/seekh")).toBe("https://facebook.com/seekh");
    expect(normalizeSocial("website", "seekhmashwy.com")).toBe("https://seekhmashwy.com");
    expect(normalizeSocial("website", "seekh")).toBe("seekh");
    // WhatsApp needs the country code; Arabic digits dial too.
    expect(normalizeSocial("whatsapp", "010 1234 5678")).toBe("+201012345678");
    expect(normalizeSocial("whatsapp", "٠١٠١٢٣٤٥٦٧٨")).toBe("+201012345678");
    expect(normalizeSocial("whatsapp", "0020 10 1234 5678")).toBe("+201012345678");
    expect(normalizeSocial("phone", "19019")).toBe("19019");
    expect(normalizeSocial("phone", " ")).toBe("");
  });

  it("shows filled links in the chosen order, without hidden ones, with the branch's numbers first choice", () => {
    const social = { instagram: "https://www.instagram.com/x", phone: "19019", whatsapp: "+201000000000", website: "https://x.test" };
    const links = shownLinks(social, { order: ["phone", "website"], hidden: ["website"], labels: { phone: { ar: "الخط الساخن" } } }, { whatsapp: "+201111111111" }, "ar");
    expect(links.map((l) => l.key)).toEqual(["phone", "instagram", "whatsapp"]);
    expect(links[0]).toMatchObject({ href: "tel:19019", label: "الخط الساخن" });
    expect(links[2]!.href).toBe("https://wa.me/201111111111");
    expect(shownLinks(social, null, undefined, "en").map((l) => l.key)).toEqual(["instagram", "whatsapp", "phone", "website"]);
  });

  it("rejects settings it can't show", () => {
    expect(contactProblems({ order: ["phone", "phone"] }, null)).toHaveLength(1);
    expect(contactProblems({ style: "big" }, null)).toHaveLength(1);
    expect(contactProblems({ labels: { phone: { en: "x".repeat(41) } } }, null)).toHaveLength(1);
    expect(contactProblems(null, { tax: { en: "VAT", ar: "ضريبة" }, extra: { en: "", ar: "" } })).toHaveLength(1);
    expect(contactProblems({ order: ["website"], hidden: [], style: "icons" }, { allergens: { en: "Ask us", ar: "اسألنا" } })).toEqual([]);
  });
});
