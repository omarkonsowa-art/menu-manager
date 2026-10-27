import { HTTPException } from "hono/http-exception";
import { and, count, eq, gte, inArray, sum } from "drizzle-orm";
import {
  addAiReview,
  AnthropicClient,
  buildPreview,
  buildRequest,
  countPdfPages,
  extractionToRows,
  extractMenu,
  isAiMediaType,
  MAX_CONTEXT_CHARS,
  PDF_TYPE,
  PROMPT_VERSION,
  type ExtractedMenu,
  type ExtractionClient,
  type SourceMediaType,
  type Usage,
} from "@menu/importer";
import { schema, type Db } from "@menu/db";
import { audit, type AuditActor } from "./audit";
import { newId } from "./ids";

const { importJobs, aiExtractions, brands, branches } = schema;

/**
 * Cost controls for AI imports (PRD section 9). Starting values from the PRD where it gives them;
 * all tunable through the environment.
 */
export interface AiImportConfig {
  model: string;
  /** Longest answer allowed per attempt. */
  maxTokens: number;
  /** Extra attempts after the first. */
  maxRetries: number;
  maxBytes: number;
  maxPages: number;
  /** USD per million tokens, for costing jobs. Check against the current Anthropic price list. */
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
  /** A job stops before it could cost more than this. */
  jobCeilingUsd: number;
  /** All AI imports of an organization in a calendar month (UTC). */
  orgMonthlyCeilingUsd: number;
  /**
   * What one AI credit stands for in real Claude API cost. Restaurants only ever see credits, so a price
   * change at Anthropic or a later markup changes this one number, not every screen.
   */
  usdPerCredit: number;
  /** Paid AI imports per branch per month, counted across each brand's branches. */
  jobsPerBranchPerMonth: number;
  backoffMs?: number;
}

export const DEFAULT_AI_CONFIG: AiImportConfig = {
  model: "claude-sonnet-5-5",
  maxTokens: 16000,
  maxRetries: 2,
  maxBytes: 20 * 1024 * 1024,
  maxPages: 15,
  // Claude Sonnet 5.5 list prices (Anthropic API, checked 15 October 2026).
  inputUsdPerMTok: 2,
  outputUsdPerMTok: 10,
  jobCeilingUsd: 1,
  orgMonthlyCeilingUsd: 20,
  usdPerCredit: 0.01,
  jobsPerBranchPerMonth: 3,
};

export interface AiImport {
  client: ExtractionClient;
  config: AiImportConfig;
}

/** AI import from environment variables, or null when no API key is set (the API then refuses PDFs and photos). */
export function aiImportFromEnv(env: Record<string, string | undefined>, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): AiImport | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  const num = (k: string, d: number) => (env[k] && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);
  const d = DEFAULT_AI_CONFIG;
  return {
    client: new AnthropicClient(env.ANTHROPIC_API_KEY, fetchImpl),
    config: {
      ...d,
      model: env.IMPORT_AI_MODEL || d.model,
      inputUsdPerMTok: num("IMPORT_AI_INPUT_USD_PER_MTOK", d.inputUsdPerMTok),
      outputUsdPerMTok: num("IMPORT_AI_OUTPUT_USD_PER_MTOK", d.outputUsdPerMTok),
      jobCeilingUsd: num("IMPORT_AI_JOB_CEILING_USD", d.jobCeilingUsd),
      orgMonthlyCeilingUsd: num("IMPORT_AI_ORG_MONTHLY_CEILING_USD", d.orgMonthlyCeilingUsd),
      usdPerCredit: num("IMPORT_AI_USD_PER_CREDIT", d.usdPerCredit) || d.usdPerCredit,
      jobsPerBranchPerMonth: num("IMPORT_AI_JOBS_PER_BRANCH_PER_MONTH", d.jobsPerBranchPerMonth),
      maxPages: num("IMPORT_AI_MAX_PAGES", d.maxPages),
    },
  };
}

export const micro = (usd: number) => Math.round(usd * 1_000_000);
/** Credits a cost uses, rounded up so a job never shows as free when it wasn't. */
export const creditsFor = (c: Pick<AiImportConfig, "usdPerCredit">, micros: number) => (micros > 0 ? Math.ceil(micros / micro(c.usdPerCredit) - 1e-9) : 0);
/** Whole credits an allowance holds, rounded down. */
export const creditsIn = (c: Pick<AiImportConfig, "usdPerCredit">, micros: number) => Math.max(0, Math.floor(micros / micro(c.usdPerCredit) + 1e-9));
export const costMicros = (c: AiImportConfig, u: Usage) => Math.round(u.input_tokens * c.inputUsdPerMTok + u.output_tokens * c.outputUsdPerMTok);

/** File type from the upload, falling back to the extension (phones often send no type). */
export function mediaTypeOf(file: File): SourceMediaType | null {
  if (isAiMediaType(file.type)) return file.type;
  const ext = file.name.toLowerCase().split(".").pop();
  return ext === "pdf" ? PDF_TYPE : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : null;
}

export async function fileHash(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** Spend and paid jobs this month, and what is left. Shown before any paid action. */
export async function aiBudget(db: Db, ai: AiImport, orgId: string, brandId: string) {
  const since = monthStart();
  const [org] = await db
    .select({ spent: sum(importJobs.aiCostMicroUsd) })
    .from(importJobs)
    .innerJoin(brands, eq(brands.id, importJobs.brandId))
    // Suggested translations spend from the same monthly credits; they don't use up AI imports.
    .where(and(eq(brands.organizationId, orgId), inArray(importJobs.kind, ["ai", "translate"]), gte(importJobs.createdAt, since)));
  const [jobs] = await db
    .select({ n: count() })
    .from(importJobs)
    .where(and(eq(importJobs.brandId, brandId), eq(importJobs.kind, "ai"), eq(importJobs.aiCached, false), gte(importJobs.createdAt, since)));
  const [b] = await db.select({ n: count() }).from(branches).where(eq(branches.brandId, brandId));
  const spentMicros = Number(org?.spent ?? 0);
  const jobsAllowed = Math.max(1, b?.n ?? 0) * ai.config.jobsPerBranchPerMonth;
  return {
    month: since.toISOString().slice(0, 7),
    spentCredits: creditsFor(ai.config, spentMicros),
    monthCredits: creditsIn(ai.config, micro(ai.config.orgMonthlyCeilingUsd)),
    remainingCredits: creditsIn(ai.config, micro(ai.config.orgMonthlyCeilingUsd) - spentMicros),
    jobCredits: creditsIn(ai.config, micro(ai.config.jobCeilingUsd)),
    jobsThisMonth: jobs?.n ?? 0,
    jobsAllowed,
    maxPages: ai.config.maxPages,
    maxMegabytes: ai.config.maxBytes / (1024 * 1024),
    model: ai.config.model,
    spentMicros,
  };
}

export interface AiEstimate {
  cached: boolean;
  pages: number | null;
  inputTokens: number | null;
  /** Most credits the job can use (every attempt using its full answer length), capped by the job ceiling. */
  maxCredits: number;
  /** One attempt with its full answer length: what a normal run uses at most. */
  likelyMaxCredits: number;
  allowed: boolean;
  reason: string | null;
  /** Why it isn't allowed, so the dashboard can say it in the reader's language. */
  reasonCode?: "job_limit" | "month_left" | "jobs_used" | null;
  budget: Omit<Awaited<ReturnType<typeof aiBudget>>, "spentMicros">;
}

interface Prepared {
  bytes: Uint8Array;
  mediaType: SourceMediaType;
  hash: string;
  /** The person's note for Claude, if any. */
  context: string;
  /** What an earlier reading is stored under: the file, plus the note when there is one. */
  cacheKey: string;
  cached: ExtractedMenu | null;
  estimate: AiEstimate;
}

/** The note sent with a file: trimmed, and refused when longer than Claude is given. */
export function importContext(raw: unknown): string {
  const context = typeof raw === "string" ? raw.trim() : "";
  if (context.length > MAX_CONTEXT_CHARS) throw new HTTPException(400, { message: `Keep the note for Claude under ${MAX_CONTEXT_CHARS} characters.` });
  return context;
}

async function prepare(db: Db, ai: AiImport, orgId: string, brandId: string, file: File, context: string): Promise<Prepared> {
  const c = ai.config;
  const mediaType = mediaTypeOf(file);
  if (!mediaType) throw new HTTPException(400, { message: "Upload a PDF, a photo (JPEG, PNG or WebP) or an .xlsx spreadsheet" });
  if (file.size > c.maxBytes) throw new HTTPException(400, { message: `The file is larger than ${c.maxBytes / (1024 * 1024)} MB. Upload a smaller file or fewer pages.` });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pages = mediaType === PDF_TYPE ? countPdfPages(bytes) : 1;
  if (pages !== null && pages > c.maxPages) throw new HTTPException(400, { message: `The PDF has ${pages} pages; the limit is ${c.maxPages}. Split it and import the parts.` });

  const hash = await fileHash(bytes);
  // A reading with a note is its own result: the same file with another note (or none) is read again.
  const cacheKey = context ? await fileHash(new TextEncoder().encode(`${hash}\n${context}`)) : hash;
  const { spentMicros, ...budget } = await aiBudget(db, ai, orgId, brandId);
  const [hit] = await db
    .select()
    .from(aiExtractions)
    .where(and(eq(aiExtractions.organizationId, orgId), eq(aiExtractions.fileHash, cacheKey), eq(aiExtractions.model, c.model), eq(aiExtractions.promptVersion, PROMPT_VERSION)));
  if (hit) {
    return { bytes, mediaType, hash, context, cacheKey, cached: hit.result as ExtractedMenu, estimate: { cached: true, pages, inputTokens: null, maxCredits: 0, likelyMaxCredits: 0, allowed: true, reason: null, reasonCode: null, budget } };
  }

  // Counting tokens is free and exact, so the job is priced before anything is paid.
  const { max_tokens: _, ...countable } = buildRequest({ bytes, mediaType, context }, c.model, c.maxTokens);
  const { input_tokens } = await ai.client.countTokens(countable);
  const perAttempt = costMicros(c, { input_tokens, output_tokens: c.maxTokens });
  const remaining = micro(c.orgMonthlyCeilingUsd) - spentMicros;
  const reasonCode: AiEstimate["reasonCode"] =
    perAttempt > micro(c.jobCeilingUsd) ? "job_limit" : perAttempt > remaining ? "month_left" : budget.jobsThisMonth >= budget.jobsAllowed ? "jobs_used" : null;
  const reason =
    perAttempt > micro(c.jobCeilingUsd)
      ? `Reading this file could use up to ${creditsFor(c, perAttempt)} credits, more than the ${budget.jobCredits}-credit limit per import. Upload fewer pages.`
      : perAttempt > remaining
        ? `This month's AI credits have ${budget.remainingCredits} left, and this file could use up to ${creditsFor(c, perAttempt)}.`
        : budget.jobsThisMonth >= budget.jobsAllowed
          ? `This brand has used its ${budget.jobsAllowed} AI imports for this month.`
          : null;
  return {
    bytes,
    mediaType,
    hash,
    context,
    cacheKey,
    cached: null,
    estimate: {
      cached: false,
      pages,
      inputTokens: input_tokens,
      maxCredits: creditsFor(c, Math.min(perAttempt * (1 + c.maxRetries), micro(c.jobCeilingUsd))),
      likelyMaxCredits: creditsFor(c, perAttempt),
      allowed: !reason,
      reason,
      reasonCode,
      budget,
    },
  };
}

/** What importing this file would cost, without paying for anything. */
export async function estimateAiImport(db: Db, ai: AiImport, orgId: string, brandId: string, file: File, context = ""): Promise<AiEstimate> {
  return (await prepare(db, ai, orgId, brandId, file, context)).estimate;
}

/**
 * Read a PDF or photo with Claude into an import preview. Stops before the job or the month
 * could go over budget, retries a limited number of times, records every billed attempt on the
 * job (including failed jobs), and reuses an earlier result for the same file.
 */
export async function createAiImportJob(db: Db, ai: AiImport, orgId: string, brandId: string, file: File, by: AuditActor, context = "") {
  const c = ai.config;
  const prep = await prepare(db, ai, orgId, brandId, file, context);
  if (!prep.estimate.allowed) throw new HTTPException(402, { message: prep.estimate.reason! });

  const id = newId("imp");
  const spent = { input: 0, output: 0, micros: 0, attempts: 0 };
  let menu = prep.cached;
  if (!menu) {
    const budget = await aiBudget(db, ai, orgId, brandId);
    const monthLeft = micro(c.orgMonthlyCeilingUsd) - budget.spentMicros;
    const perAttempt = costMicros(c, { input_tokens: prep.estimate.inputTokens ?? 0, output_tokens: c.maxTokens });
    try {
      const out = await extractMenu(ai.client, { bytes: prep.bytes, mediaType: prep.mediaType, context: prep.context }, {
        model: c.model,
        maxTokens: c.maxTokens,
        maxRetries: c.maxRetries,
        backoffMs: c.backoffMs,
        // Each retry must still fit in what is left of the job and the month at its most expensive.
        beforeAttempt: (n) => {
          if (n > 1 && (spent.micros + perAttempt > micro(c.jobCeilingUsd) || spent.micros + perAttempt > monthLeft)) {
            throw new Error("Stopped before using more AI credits than allowed");
          }
          spent.attempts = n;
        },
        onUsage: (u) => {
          spent.input += u.input_tokens;
          spent.output += u.output_tokens;
          spent.micros += costMicros(c, u);
        },
      });
      menu = out.menu;
      await db.insert(aiExtractions).values({ id: newId("aix"), organizationId: orgId, fileHash: prep.cacheKey, model: c.model, promptVersion: PROMPT_VERSION, result: menu }).onConflictDoNothing();
    } catch (e) {
      const message = (e as Error).message;
      await db.insert(importJobs).values({
        id, brandId, fileName: file.name, status: "failed", preview: {}, kind: "ai", fileHash: prep.hash, aiModel: c.model,
        aiAttempts: spent.attempts, aiInputTokens: spent.input, aiOutputTokens: spent.output, aiCostMicroUsd: spent.micros, error: message, createdBy: by.actor,
      });
      await audit(db, { ...by, action: "import.ai_failed", entity: "brand", entityId: brandId, after: { jobId: id, fileName: file.name, attempts: spent.attempts, credits: creditsFor(c, spent.micros), error: message } });
      throw new HTTPException(502, { message: `Couldn't read this file: ${message}` });
    }
  }

  const { rows, provenance } = extractionToRows(menu);
  if (!rows.length) {
    await db.insert(importJobs).values({
      id, brandId, fileName: file.name, status: "failed", preview: {}, kind: "ai", fileHash: prep.hash, aiModel: c.model, aiCached: !!prep.cached,
      aiAttempts: spent.attempts, aiInputTokens: spent.input, aiOutputTokens: spent.output, aiCostMicroUsd: spent.micros, error: "No dishes found", createdBy: by.actor,
    });
    throw new HTTPException(422, { message: "No dishes were found in this file." });
  }
  const preview = addAiReview(buildPreview(rows), provenance, { model: c.model, currency: menu.currency });
  const job = {
    id, brandId, fileName: file.name, status: "previewed" as const, preview, kind: "ai" as const, fileHash: prep.hash, aiModel: c.model, aiCached: !!prep.cached,
    aiAttempts: spent.attempts, aiInputTokens: spent.input, aiOutputTokens: spent.output, aiCostMicroUsd: spent.micros, createdBy: by.actor,
  };
  await db.insert(importJobs).values(job);
  await audit(db, { ...by, action: "import.ai", entity: "brand", entityId: brandId, after: { jobId: id, fileName: file.name, context: prep.context || null, cached: !!prep.cached, attempts: spent.attempts, credits: creditsFor(c, spent.micros), products: preview.stats.products } });
  return { id, preview, cost: { credits: creditsFor(c, spent.micros), inputTokens: spent.input, outputTokens: spent.output, attempts: spent.attempts, cached: !!prep.cached } };
}
