import { HTTPException } from "hono/http-exception";
import { and, eq } from "drizzle-orm";
import { missingTexts, type Locale, type MissingText, type TextKind } from "@menu/core";
import { buildTranslateRequest, TRANSLATE_PROMPT_VERSION, translateMaxTokens, translateTexts, type TranslateItem } from "@menu/importer";
import { schema, type Db } from "@menu/db";
import { aiBudget, costMicros, creditsFor, fileHash, micro, type AiImport } from "./ai-import";
import { audit, type AuditActor } from "./audit";
import { loadCatalog } from "./catalog";
import { newId } from "./ids";

const { importJobs, aiExtractions } = schema;

/** Most texts sent to Claude in one go; the page asks again for the rest. */
export const MAX_TRANSLATE_ITEMS = 150;

export interface TranslateAsk {
  kind: TextKind;
  id: string;
  missing: Locale;
}

export interface TranslateEstimate {
  count: number;
  cached: boolean;
  /** One attempt with its full answer length: what a normal run uses at most. */
  likelyMaxCredits: number;
  maxCredits: number;
  allowed: boolean;
  reasonCode: "job_limit" | "month_left" | null;
  remainingCredits: number;
  monthCredits: number;
}

const KIND_NAMES: Record<TextKind, string> = { name: "dish name", description: "dish description", section: "menu section", group: "group of choices", option: "choice" };

/**
 * The texts asked for that are still missing, from the catalog as it is now (never from the page),
 * each with what helps Claude translate it: what it is and which dish it belongs to.
 */
async function itemsFor(db: Db, brandId: string, asks: TranslateAsk[]) {
  const { products, categories } = await loadCatalog(db, brandId);
  const missing = new Map(missingTexts(products, categories).map((m) => [`${m.kind}/${m.id}/${m.missing}`, m]));
  const dishOf = new Map(products.map((p) => [p.id, p]));
  const context = (m: MissingText) => {
    const p = m.productId ? dishOf.get(m.productId) : undefined;
    if (!p || m.kind === "name") return undefined;
    const dish = p.name.en || p.name.ar;
    if (m.kind !== "option") return dish;
    const g = p.optionGroups.find((x) => x.options.some((o) => o.id === m.id));
    return g ? `${dish} · ${g.name.en || g.name.ar}` : dish;
  };
  const found: MissingText[] = [];
  for (const a of asks) {
    const m = missing.get(`${a.kind}/${a.id}/${a.missing}`);
    if (m && !found.includes(m)) found.push(m);
  }
  const items: TranslateItem[] = found.map((m, i) => ({ i, to: m.missing, kind: KIND_NAMES[m.kind], text: m.have, ...(context(m) ? { context: context(m) } : {}) }));
  return { found, items };
}

async function prepare(db: Db, ai: AiImport, orgId: string, brandId: string, asks: TranslateAsk[]) {
  const c = ai.config;
  if (asks.length > MAX_TRANSLATE_ITEMS) throw new HTTPException(400, { message: `Ask for at most ${MAX_TRANSLATE_ITEMS} texts at a time` });
  const { found, items } = await itemsFor(db, brandId, asks);
  if (!items.length) throw new HTTPException(400, { message: "None of these texts is missing a translation any more" });
  const req = buildTranslateRequest(items, c.model);
  const hash = await fileHash(new TextEncoder().encode(JSON.stringify(req)));
  const { spentMicros, ...budget } = await aiBudget(db, ai, orgId, brandId);
  const [hit] = await db
    .select()
    .from(aiExtractions)
    .where(and(eq(aiExtractions.organizationId, orgId), eq(aiExtractions.fileHash, hash), eq(aiExtractions.model, c.model), eq(aiExtractions.promptVersion, TRANSLATE_PROMPT_VERSION)));
  const base = { count: items.length, remainingCredits: budget.remainingCredits, monthCredits: budget.monthCredits };
  if (hit) return { found, items, hash, cached: hit.result as [number, string][], perAttempt: 0, estimate: { ...base, cached: true, likelyMaxCredits: 0, maxCredits: 0, allowed: true, reasonCode: null } as TranslateEstimate };

  // Counting tokens is free and exact, so the request is priced before anything is paid.
  const { max_tokens: _, ...countable } = req;
  const { input_tokens } = await ai.client.countTokens(countable);
  const perAttempt = costMicros(c, { input_tokens, output_tokens: translateMaxTokens(items) });
  const remaining = micro(c.orgMonthlyCeilingUsd) - spentMicros;
  const reasonCode = perAttempt > micro(c.jobCeilingUsd) ? "job_limit" : perAttempt > remaining ? "month_left" : null;
  const estimate: TranslateEstimate = {
    ...base,
    cached: false,
    likelyMaxCredits: creditsFor(c, perAttempt),
    maxCredits: creditsFor(c, Math.min(perAttempt * (1 + c.maxRetries), micro(c.jobCeilingUsd))),
    allowed: !reasonCode,
    reasonCode,
  };
  return { found, items, hash, cached: null, perAttempt, estimate };
}

/** What suggesting these translations would cost, without paying for anything. */
export async function estimateTranslations(db: Db, ai: AiImport, orgId: string, brandId: string, asks: TranslateAsk[]) {
  return (await prepare(db, ai, orgId, brandId, asks)).estimate;
}

/**
 * Ask Claude for the missing translations. Nothing is saved to the catalog: the page shows them
 * as suggestions that staff check and save. Every billed attempt is recorded (as a "translate"
 * job, so it counts against the organization's monthly AI credits), and the same request is
 * answered from the earlier result instead of being paid for twice.
 */
export async function suggestTranslations(db: Db, ai: AiImport, orgId: string, brandId: string, asks: TranslateAsk[], by: AuditActor) {
  const c = ai.config;
  const prep = await prepare(db, ai, orgId, brandId, asks);
  if (!prep.estimate.allowed) {
    throw new HTTPException(402, {
      message:
        prep.estimate.reasonCode === "job_limit"
          ? `These texts could use up to ${prep.estimate.likelyMaxCredits} credits at once. Ask for fewer at a time.`
          : `This month's AI credits have ${prep.estimate.remainingCredits} left, and these texts could use up to ${prep.estimate.likelyMaxCredits}.`,
    });
  }
  const id = newId("imp");
  const spent = { input: 0, output: 0, micros: 0, attempts: 0 };
  const record = (status: "accepted" | "failed", error?: string) =>
    db.insert(importJobs).values({
      id, brandId, fileName: "Suggested translations", status, preview: { texts: prep.items.length }, kind: "translate", fileHash: prep.hash, aiModel: c.model, aiCached: !!prep.cached,
      aiAttempts: spent.attempts, aiInputTokens: spent.input, aiOutputTokens: spent.output, aiCostMicroUsd: spent.micros, error: error ?? null, createdBy: by.actor,
    });

  let pairs = prep.cached;
  if (!pairs) {
    const monthLeft = micro(c.orgMonthlyCeilingUsd) - (await aiBudget(db, ai, orgId, brandId)).spentMicros;
    try {
      const out = await translateTexts(ai.client, prep.items, {
        model: c.model,
        maxRetries: c.maxRetries,
        backoffMs: c.backoffMs,
        // Each retry must still fit in what is left of the job and the month at its most expensive.
        beforeAttempt: (n) => {
          if (n > 1 && (spent.micros + prep.perAttempt > micro(c.jobCeilingUsd) || spent.micros + prep.perAttempt > monthLeft)) throw new Error("Stopped before using more AI credits than allowed");
          spent.attempts = n;
        },
        onUsage: (u) => {
          spent.input += u.input_tokens;
          spent.output += u.output_tokens;
          spent.micros += costMicros(c, u);
        },
      });
      pairs = [...out.translations];
      await db.insert(aiExtractions).values({ id: newId("aix"), organizationId: orgId, fileHash: prep.hash, model: c.model, promptVersion: TRANSLATE_PROMPT_VERSION, result: pairs }).onConflictDoNothing();
    } catch (e) {
      const message = (e as Error).message;
      await record("failed", message);
      await audit(db, { ...by, action: "translate.ai_failed", entity: "brand", entityId: brandId, after: { jobId: id, texts: prep.items.length, attempts: spent.attempts, credits: creditsFor(c, spent.micros), error: message } });
      throw new HTTPException(502, { message: `Couldn't suggest translations: ${message}` });
    }
  }
  await record("accepted");
  await audit(db, { ...by, action: "translate.ai", entity: "brand", entityId: brandId, after: { jobId: id, texts: prep.items.length, cached: !!prep.cached, attempts: spent.attempts, credits: creditsFor(c, spent.micros) } });
  const byIndex = new Map(pairs);
  const suggestions = prep.found.flatMap((m, i) => (byIndex.has(i) ? [{ kind: m.kind, id: m.id, missing: m.missing, text: byIndex.get(i)! }] : []));
  return { suggestions, cost: { credits: creditsFor(c, spent.micros), attempts: spent.attempts, cached: !!prep.cached } };
}
