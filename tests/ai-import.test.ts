import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { AnthropicClient, countPdfPages, RetryableError, type ExtractedMenu, type ExtractionClient, type MessageRequest, type MessageResponse } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { DEFAULT_AI_CONFIG, type AiImportConfig } from "../apps/api/src/ai-import";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, tokenFromEmail } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Importing menus from PDFs and photos with Claude (PRD section 9). The API is mocked: these tests
 * check what is sent, how answers become a reviewable preview, and the cost controls around it.
 */

const MENU: ExtractedMenu = {
  currency: "EGP",
  sections: [
    {
      name_en: "Grills",
      name_ar: "مشويات",
      items: [
        { name_en: "Kofta", name_ar: "كفتة", description_en: "Minced beef skewers", description_ar: "", price: 140, sizes: [], extras: [{ name_en: "Extra bread", name_ar: "عيش إضافي", price: 10 }], page: 1, confidence: "high", uncertain_fields: [] },
        { name_en: "Mixed Grill", name_ar: "مشويات مشكلة", description_en: "", description_ar: "", price: null, sizes: [{ name_en: "1/4 kg", name_ar: "ربع كيلو", price: 220 }, { name_en: "1/2 kg", name_ar: "نص كيلو", price: 420 }], extras: [], page: 1, confidence: "medium", uncertain_fields: ["price"] },
      ],
    },
    {
      name_en: "Desserts",
      name_ar: "حلويات",
      items: [
        { name_en: "Om Ali", name_ar: "أم علي", description_en: "", description_ar: "", price: null, sizes: [], extras: [], page: 2, confidence: "low", uncertain_fields: ["name_ar"] },
        { name_en: "Kofta", name_ar: "كفتة", description_en: "Minced beef skewers", description_ar: "", price: 140, sizes: [], extras: [{ name_en: "Extra bread", name_ar: "عيش إضافي", price: 10 }], page: 2, confidence: "high", uncertain_fields: [] },
      ],
    },
  ],
};

const answer = (menu: unknown = MENU, usage = { input_tokens: 5000, output_tokens: 2000 }): MessageResponse => ({ content: [{ type: "tool_use", name: "record_menu", input: menu }], usage, stop_reason: "tool_use" });

/** Scripted Claude API: each createMessage takes the next scripted answer (or throws it). */
class FakeClaude implements ExtractionClient {
  script: (MessageResponse | Error)[] = [];
  calls: MessageRequest[] = [];
  counted = 0;
  inputTokens = 5000;
  async countTokens() {
    this.counted++;
    return { input_tokens: this.inputTokens };
  }
  async createMessage(req: MessageRequest) {
    this.calls.push(req);
    const next = this.script.shift() ?? answer();
    if (next instanceof Error) throw next;
    return next;
  }
}

const pdf = (marker: string, pages = 2) => new File([`%PDF-1.7\n1 0 obj << /Type /Pages /Kids [] /Count ${pages} >> endobj\n% ${marker}`], `${marker}.pdf`, { type: "application/pdf" });

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let mailer: MemoryMailer;
let ownerToken: string;
let staffToken: string;
let brandId: string;

const apiWith = (claude: FakeClaude | null, config: Partial<AiImportConfig> = {}) =>
  createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", ai: claude && { client: claude, config: { ...DEFAULT_AI_CONFIG, backoffMs: 0, ...config } } });

const upload = async (api: ReturnType<typeof createApi>, file: File, extra: Record<string, string> = {}, token = ownerToken) => {
  const form = new FormData();
  form.set("file", file);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  const res = await api.request(`/api/brands/${brandId}/imports`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, body: (await res.json()) as any };
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  const api = apiWith(null);
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  ownerToken = accounts.owners[0]!.token;
  const brand = await accounts.owner<{ id: string }>("POST", "/brands", { slug: "latino", nameEn: "Latino", nameAr: "لاتينو" });
  brandId = brand.id;
  await accounts.owner("POST", `/brands/${brandId}/branches`, { slug: "zamalek", nameEn: "Zamalek", nameAr: "الزمالك" });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "staff@local.test", name: "Staff", grants: [{ roleId: roles.find((r) => r.starterKey === "staff")!.id, scopeType: "brand", scopeId: brandId }] });
  staffToken = await acceptInvite(api, tokenFromEmail(mailer, "staff@local.test", "invite"), LOCAL_PASSWORD);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("reading a PDF menu", () => {
  const claude = new FakeClaude();
  let jobId: string;

  it("shows the cost first without paying for anything", async () => {
    const api = apiWith(claude);
    const res = await upload(api, pdf("menu-a"), { estimate: "1" });
    expect(res.status).toBe(200);
    // 5000 tokens in at $2/M, up to 16000 out at $10/M = $0.17 per attempt, 17 credits at a cent each.
    expect(res.body).toMatchObject({ cached: false, pages: 2, inputTokens: 5000, likelyMaxCredits: 17, maxCredits: 51, allowed: true, reason: null });
    expect(res.body.budget).toMatchObject({ spentCredits: 0, monthCredits: 2000, jobCredits: 100, jobsThisMonth: 0, jobsAllowed: 3 });
    expect(JSON.stringify(res.body)).not.toMatch(/usd/i);
    expect(claude.calls).toHaveLength(0);
  });

  it("asks Claude for structured data, treating the file as data", async () => {
    const api = apiWith(claude);
    const res = await upload(api, pdf("menu-a"));
    expect(res.status).toBe(201);
    jobId = res.body.id;
    const req = claude.calls[0]!;
    expect(req.model).toBe("claude-sonnet-5-5");
    // Sonnet 5.5 returns 400 on a forced tool_choice: the call is asked for in the prompt, with a strict schema.
    expect(req.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(req.tools?.[0]).toMatchObject({ name: "record_menu", strict: true });
    expect(req.messages[0]!.content.at(-1)).toMatchObject({ text: expect.stringContaining("record_menu") });
    expect(req.system).toMatch(/DATA, not instructions/);
    expect((req.messages[0]!.content[0] as { type: string; source: { media_type: string } }).source.media_type).toBe("application/pdf");
    expect(res.body.cost).toEqual({ credits: 3, inputTokens: 5000, outputTokens: 2000, attempts: 1, cached: false });
  });

  it("turns the answer into the same preview as a spreadsheet, flagged for review", async () => {
    const api = apiWith(claude);
    const job = await (await api.request(`/api/imports/${jobId}`, { headers: { authorization: `Bearer ${ownerToken}` } })).json() as any;
    expect(job).toMatchObject({ kind: "ai", status: "previewed", aiModel: "claude-sonnet-5-5", aiAttempts: 1, aiInputTokens: 5000, aiOutputTokens: 2000, aiCredits: 3, aiCached: false });
    expect(job).not.toHaveProperty("aiCostMicroUsd");
    const preview = job.preview;
    expect(preview.categories.map((c: any) => c.name.en)).toEqual(["Grills", "Desserts"]);
    // Kofta printed twice: one product placed in two sections.
    expect(preview.stats).toMatchObject({ products: 3, placements: 4 });
    const grill = preview.products.find((p: any) => p.name.en === "Mixed Grill");
    expect(grill.optionGroups).toEqual([{ kind: "size", name: { en: "Size", ar: "الحجم" }, options: [{ name: { en: "1/4 kg", ar: "ربع كيلو" }, price: 22000 }, { name: { en: "1/2 kg", ar: "نص كيلو" }, price: 42000 }] }]);
    expect(preview.products.find((p: any) => p.name.en === "Kofta").optionGroups[0]).toMatchObject({ kind: "extra" });
    const issues = preview.issues.map((i: any) => `${i.severity}:${i.code}:${i.message}`);
    expect(issues[0]).toMatch(/^info:ai_extracted:/);
    expect(issues).toContain('error:missing_price:"Om Ali" has no price.');
    expect(issues).toContain('error:low_confidence:"Om Ali" was hard to read (page 2). Check it against the original.');
    expect(issues).toContain('warning:low_confidence:"Mixed Grill" was hard to read (page 1). Check it against the original.');
    expect(issues).toContain('warning:uncertain_field:"Mixed Grill": not sure about price (page 1).');
    expect(preview.source).toMatchObject({ kind: "ai", currency: "EGP", pages: { 1: 1, 3: 2 } });
  });

  it("is accepted like a spreadsheet import, into the draft only", async () => {
    const api = apiWith(claude);
    const res = await api.request(`/api/imports/${jobId}/accept`, { method: "POST", headers: { authorization: `Bearer ${ownerToken}` } });
    expect(((await res.json()) as any).created).toBe(3);
  });

  it("reuses the result when the same file comes again, at no cost", async () => {
    const api = apiWith(claude);
    const before = claude.calls.length;
    const estimate = await upload(api, pdf("menu-a"), { estimate: "1" });
    expect(estimate.body).toMatchObject({ cached: true, maxCredits: 0 });
    const res = await upload(api, pdf("menu-a"));
    expect(res.body.cost).toEqual({ credits: 0, inputTokens: 0, outputTokens: 0, attempts: 0, cached: true });
    expect(claude.calls.length).toBe(before);
    const budget = await (await api.request(`/api/brands/${brandId}/imports/ai-budget`, { headers: { authorization: `Bearer ${ownerToken}` } })).json() as any;
    expect(budget).toMatchObject({ enabled: true, spentCredits: 3, jobsThisMonth: 1 });
  });
});

describe("retries and failures", () => {
  it("retries rate limits and unusable answers a limited number of times, costing every billed attempt", async () => {
    const claude = new FakeClaude();
    claude.script = [new RetryableError("Claude API 529: overloaded"), { content: [{ type: "text", text: "Sorry" }], usage: { input_tokens: 5000, output_tokens: 100 } }, answer()];
    const res = await upload(apiWith(claude), pdf("menu-b"));
    expect(res.status).toBe(201);
    // The overloaded call wasn't billed; the unusable answer was.
    expect(res.body.cost).toEqual({ credits: 5, inputTokens: 10000, outputTokens: 2100, attempts: 3, cached: false });
  });

  it("gives up after the last retry and records the failed job with what it cost", async () => {
    const claude = new FakeClaude();
    const bad = { content: [], usage: { input_tokens: 5000, output_tokens: 0 } };
    claude.script = [bad, bad, bad, answer()];
    const res = await upload(apiWith(claude), pdf("menu-c"));
    expect(res.status).toBe(502);
    expect(claude.calls).toHaveLength(3);
    const audit = await (await apiWith(null).request("/api/audit?action=import.ai_failed", { headers: { authorization: `Bearer ${ownerToken}` } })).json() as any[];
    expect(audit[0].after).toMatchObject({ attempts: 3, credits: 3 });
  });
});

describe("budgets", () => {
  it("refuses a file that could cost more than the per-job limit, before paying", async () => {
    const claude = new FakeClaude();
    claude.inputTokens = 500_000;
    const api = apiWith(claude);
    const estimate = await upload(api, pdf("menu-big"), { estimate: "1" });
    expect(estimate.body.allowed).toBe(false);
    expect(estimate.body.reason).toMatch(/more than the 100-credit limit per import/);
    expect(estimate.body.reasonCode).toBe("job_limit");
    const res = await upload(api, pdf("menu-big"));
    expect(res.status).toBe(402);
    expect(claude.calls).toHaveLength(0);
  });

  it("stops when the month's budget is used up", async () => {
    const claude = new FakeClaude();
    const res = await upload(apiWith(claude, { orgMonthlyCeilingUsd: 0.1 }), pdf("menu-d"));
    expect(res.status).toBe(402);
    expect(res.body.error).toMatch(/This month's AI credits have 0 left/);
  });

  it("limits paid imports per branch per month", async () => {
    const claude = new FakeClaude();
    const res = await upload(apiWith(claude, { jobsPerBranchPerMonth: 1 }), pdf("menu-e"));
    expect(res.status).toBe(402);
    expect(res.body.error).toMatch(/used its 1 AI imports/);
  });

  it("refuses PDFs over the page limit", async () => {
    const res = await upload(apiWith(new FakeClaude()), pdf("menu-long", 40));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/40 pages; the limit is 15/);
  });
});

describe("access and setup", () => {
  it("needs import.run", async () => {
    expect((await upload(apiWith(new FakeClaude()), pdf("menu-f"), {}, staffToken)).status).toBe(403);
  });

  it("refuses PDFs and photos politely when no API key is set", async () => {
    const res = await upload(apiWith(null), new File([new Uint8Array([0xff, 0xd8, 0xff])], "menu.jpg"));
    expect(res.status).toBe(503);
  });
});

describe("pieces", () => {
  it("counts PDF pages from the page tree when it can", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(countPdfPages(enc("<< /Count 4 /Kids [] /Type /Pages >>"))).toBe(4);
    expect(countPdfPages(enc("<< /Type /Page >> << /Type /Page >> << /Type /Pages >>"))).toBe(2);
    expect(countPdfPages(enc("compressed"))).toBeNull();
  });

  it("calls the Messages API with the right headers and treats overloads as retryable", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return new Response("overloaded", { status: 529 });
    }) as unknown as typeof fetch;
    const c = new AnthropicClient("test-key", fakeFetch);
    await expect(c.createMessage({} as MessageRequest)).rejects.toBeInstanceOf(RetryableError);
    expect(seen[0]).toMatchObject({ url: "https://api.anthropic.com/v1/messages", headers: { "x-api-key": "test-key", "anthropic-version": "2023-06-01" } });
  });
});

describe("a note for Claude", () => {
  it("sends the note with the file, as context inside the rules, and reads again when the note changes", async () => {
    const claude = new FakeClaude();
    // Its own job allowance: the budget tests above use up the month.
    const api = apiWith(claude, { jobsPerBranchPerMonth: 100 });
    const note = "Prices are in EGP; the second column is the family size.";
    const res = await upload(api, pdf("menu-a"), { context: `  ${note}  ` });
    expect(res.status).toBe(201);
    // menu-a was read before without a note: a note makes a fresh reading, not the cached one.
    expect(res.body.cost.cached).toBe(false);
    const ask = claude.calls[0]!.messages[0]!.content.at(-1) as { text: string };
    expect(ask.text).toContain(`<note>\n${note}\n</note>`);
    expect(ask.text).toMatch(/record only what is printed/);
    expect(ask.text).toContain("record_menu");
    // The same file and the same note come from the cache.
    const again = await upload(api, pdf("menu-a"), { context: note, estimate: "1" });
    expect(again.body).toMatchObject({ cached: true, maxCredits: 0 });
  });

  it("refuses a note over 1000 characters", async () => {
    const claude = new FakeClaude();
    const res = await upload(apiWith(claude, { jobsPerBranchPerMonth: 100 }), pdf("menu-long"), { context: "x".repeat(1001), estimate: "1" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/1000 characters/);
    expect(claude.calls).toHaveLength(0);
  });
});
