import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { parseTranslations, RetryableError, type ExtractionClient, type MessageRequest, type MessageResponse } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { DEFAULT_AI_CONFIG, type AiImportConfig } from "../apps/api/src/ai-import";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { client, seedAccounts, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Translations suggested by Claude for texts in one language only. The API is mocked: these tests
 * check what is sent, that nothing is saved without review, and the credit limits around it.
 */

/** Answers with "EN:<text>" / "AR:<text>" for every text it was sent. */
class FakeClaude implements ExtractionClient {
  calls: MessageRequest[] = [];
  script: (MessageResponse | Error)[] = [];
  async countTokens() {
    return { input_tokens: 800 };
  }
  async createMessage(req: MessageRequest) {
    this.calls.push(req);
    const next = this.script.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    const text = (req.messages[0]!.content[0] as { text: string }).text;
    const items = JSON.parse(text.slice(text.indexOf("["))) as { i: number; to: string; text: string }[];
    const translations = items.map((x) => ({ i: x.i, text: `${x.to.toUpperCase()}:${x.text}` }));
    return { content: [{ type: "text", text: JSON.stringify({ translations }) }], usage: { input_tokens: 800, output_tokens: 300 }, stop_reason: "end_turn" };
  }
}

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let mailer: MemoryMailer;
let token: string;
let brandId: string;
let dishId: string;
let sectionId: string;

const apiWith = (claude: FakeClaude | null, config: Partial<AiImportConfig> = {}) =>
  createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", ai: claude && { client: claude, config: { ...DEFAULT_AI_CONFIG, backoffMs: 0, ...config } } });
const as = (claude: FakeClaude | null, config: Partial<AiImportConfig> = {}): ApiCall => client(apiWith(claude, config), token);
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  const accounts = await seedAccounts(apiWith(null), dbHandle.db, mailer);
  token = accounts.owners[0]!.token;
  brandId = (await accounts.owner<{ id: string }>("POST", "/brands", { slug: "seekh", nameEn: "Seekh", nameAr: "سيخ" })).id;
  sectionId = (await accounts.owner<{ id: string }>("POST", `/brands/${brandId}/categories`, { nameAr: "مشويات" })).id;
  dishId = (await accounts.owner<{ id: string }>("POST", `/brands/${brandId}/products`, { nameAr: "كفتة حاتي", descriptionEn: "Charcoal kofta", price: 15000, categoryIds: [sectionId] })).id;
});

afterAll(async () => {
  await dbHandle?.close();
});

const items = () => [
  { kind: "section", id: sectionId, missing: "en" },
  { kind: "name", id: dishId, missing: "en" },
  { kind: "description", id: dishId, missing: "ar" },
];

describe("AI translation suggestions", () => {
  it("prices the request without paying for it", async () => {
    const claude = new FakeClaude();
    const est = await as(claude)<{ count: number; likelyMaxCredits: number; allowed: boolean; cached: boolean }>("POST", `/brands/${brandId}/translations/suggest`, { items: items(), estimate: true });
    expect(est).toMatchObject({ count: 3, allowed: true, cached: false });
    expect(est.likelyMaxCredits).toBeGreaterThan(0);
    expect(claude.calls).toHaveLength(0);
  });

  it("suggests translations without saving them, and charges the monthly credits", async () => {
    const claude = new FakeClaude();
    const call = as(claude);
    const before = await call<{ spentCredits: number }>("GET", `/brands/${brandId}/imports/ai-budget`);
    const r = await call<{ suggestions: { kind: string; id: string; missing: string; text: string }[]; cost: { credits: number; cached: boolean } }>("POST", `/brands/${brandId}/translations/suggest`, { items: items() });
    expect(r.suggestions).toEqual([
      { kind: "section", id: sectionId, missing: "en", text: "EN:مشويات" },
      { kind: "name", id: dishId, missing: "en", text: "EN:كفتة حاتي" },
      { kind: "description", id: dishId, missing: "ar", text: "AR:Charcoal kofta" },
    ]);
    expect(r.cost).toMatchObject({ cached: false });
    expect(r.cost.credits).toBeGreaterThan(0);
    // Structured output, not forced tool use; the dish is named for the description.
    const req = claude.calls[0]!;
    expect(req.tool_choice).toBeUndefined();
    expect(req.output_config).toMatchObject({ effort: "low", format: { type: "json_schema" } });
    expect((req.messages[0]!.content[0] as { text: string }).text).toContain('"context":"كفتة حاتي"');
    // Nothing reaches the catalog until someone saves it.
    const cat = await call<{ products: { id: string; name: { en: string } }[] }>("GET", `/brands/${brandId}/catalog/editor`);
    expect(cat.products.find((p) => p.id === dishId)!.name.en).toBe("");
    const after = await call<{ spentCredits: number }>("GET", `/brands/${brandId}/imports/ai-budget`);
    expect(after.spentCredits).toBe(before.spentCredits + r.cost.credits);
  });

  it("answers the same request again from the earlier result for free", async () => {
    const claude = new FakeClaude();
    const r = await as(claude)<{ suggestions: unknown[]; cost: { credits: number; cached: boolean } }>("POST", `/brands/${brandId}/translations/suggest`, { items: items() });
    expect(r.cost).toEqual({ credits: 0, attempts: 0, cached: true });
    expect(r.suggestions).toHaveLength(3);
    expect(claude.calls).toHaveLength(0);
  });

  it("stops before going over the month's credits, and when AI isn't set up", async () => {
    const claude = new FakeClaude();
    const poor = as(claude, { orgMonthlyCeilingUsd: 0.001 });
    expect(await status(poor("POST", `/brands/${brandId}/translations/suggest`, { items: [{ kind: "name", id: dishId, missing: "en" }] }))).toBe(402);
    expect(claude.calls).toHaveLength(0);
    expect(await status(as(null)("POST", `/brands/${brandId}/translations/suggest`, { items: items() }))).toBe(503);
  });

  it("only translates texts that are still missing", async () => {
    const call = as(new FakeClaude());
    await call("PUT", `/brands/${brandId}/translations`, { fills: [{ kind: "section", id: sectionId, missing: "en", text: "Grills" }] });
    expect(await status(call("POST", `/brands/${brandId}/translations/suggest`, { items: [{ kind: "section", id: sectionId, missing: "en" }] }))).toBe(400);
  });

  it("reads the answer defensively", () => {
    const asked = [{ i: 0, to: "en" as const, text: "كفتة", kind: "dish name" }];
    const res = (text: string, stop = "end_turn") => ({ content: [{ type: "text", text }], stop_reason: stop });
    expect([...parseTranslations(res(JSON.stringify({ translations: [{ i: 0, text: " Kofta " }, { i: 9, text: "x" }] })), asked)]).toEqual([[0, "Kofta"]]);
    expect(() => parseTranslations(res("not json"), asked)).toThrow(RetryableError);
    expect(() => parseTranslations(res("{}", "max_tokens"), asked)).toThrow(RetryableError);
    expect(() => parseTranslations(res("{}", "refusal"), asked)).toThrow(/declined/);
  });
});
