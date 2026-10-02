import { readFileSync } from "node:fs";
import type { Hono } from "hono";

/**
 * Milestone 1 seed through the public API: Seekh Mashwy brand, two test branches,
 * the test-price spreadsheet imported and accepted, every product activated in both
 * branches, and both branches published. Returns the ids the caller needs.
 */
export async function seedSeekhMashwy(api: Hono<any>, xlsxPath: string) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await api.request(`/api${path}`, {
      method,
      headers: body instanceof FormData ? { "x-actor": "seed" } : { "content-type": "application/json", "x-actor": "seed" },
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(`${method} ${path} failed: ${json.error}`);
    return json;
  };

  const brand = await call<{ id: string }>("POST", "/brands", {
    slug: "seekh-mashwy",
    nameEn: "Seekh Mashwy",
    nameAr: "سيخ مشوي",
    notice: { en: "Test menu: prices are random test values.", ar: "قائمة تجريبية: الأسعار قيم اختبارية عشوائية." },
  });
  const branchA = await call<{ id: string; qrToken: string }>("POST", `/brands/${brand.id}/branches`, { slug: "test-a", nameEn: "Test Branch A", nameAr: "الفرع التجريبي أ" });
  const branchB = await call<{ id: string; qrToken: string }>("POST", `/brands/${brand.id}/branches`, { slug: "test-b", nameEn: "Test Branch B", nameAr: "الفرع التجريبي ب" });

  const form = new FormData();
  form.set("file", new File([readFileSync(xlsxPath)], "Seekh Mashwy Menu - test prices.xlsx"));
  const job = await call<{ id: string; preview: { stats: Record<string, number>; issues: unknown[] } }>("POST", `/brands/${brand.id}/imports`, form);
  const accepted = await call<{ created: number }>("POST", `/imports/${job.id}/accept`);

  for (const b of [branchA, branchB]) {
    await call("POST", `/branches/${b.id}/activate-all`);
    await call("POST", `/branches/${b.id}/publish`);
  }
  return { brandId: brand.id, branchA, branchB, importJobId: job.id, preview: job.preview, accepted, call };
}

// Run directly: seed the persistent local environment used by `npm run dev`.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { openLocal } = await import("./dev");
  const env = await openLocal();
  const existing = (await (await env.api.request("/api/brands")).json()) as unknown[];
  if (existing.length) {
    console.log("Already seeded. Delete .data/ to start over.");
  } else {
    const s = await seedSeekhMashwy(env.api, "tests/seekh-mashwy-test-prices.xlsx");
    console.log(`Imported ${s.accepted.created} products.`);
    console.log(`Branch A menu: ${env.guestUrl}/m/${s.branchA.qrToken}`);
    console.log(`Branch B menu: ${env.guestUrl}/m/${s.branchB.qrToken}`);
  }
  await env.close();
}
