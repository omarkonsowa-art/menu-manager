import { HTTPException } from "hono/http-exception";
import { and, count, eq, gte, sum } from "drizzle-orm";
import {
  addAiReview,
  AnthropicClient,
  buildPreview,
  buildRequest,
  countPdfPages,
  extractionToRows,
  extractMenu,
  isAiMediaType,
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
  inputUsdPerMTok: 3,
  outputUsdPerMTok: 15,
  jobCeilingUsd: 1,
  orgMonthlyCeilingUsd: 20,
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
      jobsPerBranchPerMonth: num("IMPORT_AI_JOBS_PER_BRANCH_PER_MONTH", d.jobsPerBranchPerMonth),
      maxPages: num("IMPORT_AI_MAX_PAGES", d.maxPages),
    },
  };
}

const micro = (usd: number) => Math.round(usd * 1_000_000);
const usd = (micros: number) => Math.round(micros) / 1_000_000;
const costMicros = (c: AiImportConfig, u: Usage) => Math.round(u.input_tokens * c.inputUsdPerMTok + u.output_tokens * c.outputUsdPerMTok);

/** File type from the upload, falling back to the extension (phones often send no type). */
export function mediaTypeOf(file: File): SourceMediaType | null {
  if (isAiMediaType(file.type)) return file.type;
  const ext = file.name.toLowerCase().split(".").pop();
  return ext === "pdf" ? PDF_TYPE : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : null;
}

async function fileHash(bytes: Uint8Array) {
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
    .where(and(eq(brands.organizationId, orgId), eq(importJobs.kind, "ai"), gte(importJobs.createdAt, since)));
  const [jobs] = await db
    .select({ n: count() })
    .from(importJobs)
    .where(and(eq(importJobs.brandId, brandId), eq(importJobs.kind, "ai"), eq(importJobs.aiCached, false), gte(importJobs.createdAt, since)));
  const [b] = await db.select({ n: count() }).from(branches).where(eq(branches.brandId, brandId));
  const spentMicros = Number(org?.spent ?? 0);
  const jobsAllowed = Math.max(1, b?.n ?? 0) * ai.config.jobsPerBranchPerMonth;
  return {
    month: since.toISOString().slice(0, 7),
    spentUsd: usd(spentMicros),
    monthCeilingUsd: ai.config.orgMonthlyCeilingUsd,
    remainingUsd: usd(Math.max(0, micro(ai.config.orgMonthlyCeilingUsd) - spentMicros)),
    jobCeilingUsd: ai.config.jobCeilingUsd,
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
  /** Most the job can cost (every attempt using its full answer length), capped by the job ceiling. */
  maxCostUsd: number;
  /** One attempt with its full answer length: what a normal run costs at most. */
  likelyMaxCostUsd: number;
  allowed: boolean;
  reason: string | null;
  budget: Omit<Awaited<ReturnType<typeof aiBudget>>, "spentMicros">;
}

interface Prepared {
  bytes: Uint8Array;
  mediaType: SourceMediaType;
  hash: string;
  cached: ExtractedMenu | null;
  estimate: AiEstimate;
}

async function prepare(db: Db, ai: AiImport, orgId: string, brandId: string, file: File): Promise<Prepared> {
  const c = ai.config;
  const mediaType = mediaTypeOf(file);
  if (!mediaType) throw new HTTPException(400, { message: "Upload a PDF, a photo (JPEG, PNG or WebP) or an .xlsx spreadsheet" });
  if (file.size > c.maxBytes) throw new HTTPException(400, { message: `The file is larger than ${c.maxBytes / (1024 * 1024)} MB. Upload a smaller file or fewer pages.` });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pages = mediaType === PDF_TYPE ? countPdfPages(bytes) : 1;
  if (pages !== null && pages > c.maxPages) throw new HTTPException(400, { message: `The PDF has ${pages} pages; the limit is ${c.maxPages}. Split it and import the parts.` });

  const hash = await fileHash(bytes);
  const { spentMicros, ...budget } = await aiBudget(db, ai, orgId, brandId);
  const [hit] = await db
    .select()
    .from(aiExtractions)
    .where(and(eq(aiExtractions.organizationId, orgId), eq(aiExtractions.fileHash, hash), eq(aiExtractions.model, c.model), eq(aiExtractions.promptVersion, PROMPT_VERSION)));
  if (hit) {
    return { bytes, mediaType, hash, cached: hit.result as ExtractedMenu, estimate: { cached: true, pages, inputTokens: null, maxCostUsd: 0, likelyMaxCostUsd: 0, allowed: true, reason: null, budget } };
  }

  // Counting tokens is free and exact, so the job is priced before anything is paid.
  const { max_tokens: _, ...countable } = buildRequest({ bytes, mediaType }, c.model, c.maxTokens);
  const { input_tokens } = await ai.client.countTokens(countable);
  const perAttempt = costMicros(c, { input_tokens, output_tokens: c.maxTokens });
  const remaining = micro(c.orgMonthlyCeilingUsd) - spentMicros;
  const reason =
    perAttempt > micro(c.jobCeilingUsd)
      ? `Reading this file could cost up to $${usd(perAttempt)}, more than the $${c.jobCeilingUsd} limit per import. Upload fewer pages.`
      : perAttempt > remaining
        ? `This month's AI import budget has $${usd(Math.max(0, remaining))} left, and this file could cost up to $${usd(perAttempt)}.`
        : budget.jobsThisMonth >= budget.jobsAllowed
          ? `This brand has used its ${budget.jobsAllowed} AI imports for this month.`
          : null;
  return {
    bytes,
    mediaType,
    hash,
    cached: null,
    estimate: {
      cached: false,
      pages,
      inputTokens: input_tokens,
      maxCostUsd: usd(Math.min(perAttempt * (1 + c.maxRetries), micro(c.jobCeilingUsd))),
      likelyMaxCostUsd: usd(perAttempt),
      allowed: !reason,
      reason,
      budget,
    },
  };
}

/** What importing this file would cost, without paying for anything. */
export async function estimateAiImport(db: Db, ai: AiImport, orgId: string, brandId: string, file: File): Promise<AiEstimate> {
  return (await prepare(db, ai, orgId, brandId, file)).estimate;
}

/**
 * Read a PDF or photo with Claude into an import preview. Stops before the job or the month
 * could go over budget, retries a limited number of times, records every billed attempt on the
 * job (including failed jobs), and reuses an earlier result for the same file.
 */
export async function createAiImportJob(db: Db, ai: AiImport, orgId: string, brandId: string, file: File, by: AuditActor) {
  const c = ai.config;
  const prep = await prepare(db, ai, orgId, brandId, file);
  if (!prep.estimate.allowed) throw new HTTPException(402, { message: prep.estimate.reason! });

  const id = newId("imp");
  const spent = { input: 0, output: 0, micros: 0, attempts: 0 };
  let menu = prep.cached;
  if (!menu) {
    const budget = await aiBudget(db, ai, orgId, brandId);
    const monthLeft = micro(c.orgMonthlyCeilingUsd) - budget.spentMicros;
    const perAttempt = costMicros(c, { input_tokens: prep.estimate.inputTokens ?? 0, output_tokens: c.maxTokens });
    try {
      const out = await extractMenu(ai.client, { bytes: prep.bytes, mediaType: prep.mediaType }, {
        model: c.model,
        maxTokens: c.maxTokens,
        maxRetries: c.maxRetries,
        backoffMs: c.backoffMs,
        // Each retry must still fit in what is left of the job and the month at its most expensive.
        beforeAttempt: (n) => {
          if (n > 1 && (spent.micros + perAttempt > micro(c.jobCeilingUsd) || spent.micros + perAttempt > monthLeft)) {
            throw new Error("Stopped before going over the AI budget");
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
      await db.insert(aiExtractions).values({ id: newId("aix"), organizationId: orgId, fileHash: prep.hash, model: c.model, promptVersion: PROMPT_VERSION, result: menu }).onConflictDoNothing();
    } catch (e) {
      const message = (e as Error).message;
      await db.insert(importJobs).values({
        id, brandId, fileName: file.name, status: "failed", preview: {}, kind: "ai", fileHash: prep.hash, aiModel: c.model,
        aiAttempts: spent.attempts, aiInputTokens: spent.input, aiOutputTokens: spent.output, aiCostMicroUsd: spent.micros, error: message, createdBy: by.actor,
      });
      await audit(db, { ...by, action: "import.ai_failed", entity: "brand", entityId: brandId, after: { jobId: id, fileName: file.name, attempts: spent.attempts, costUsd: usd(spent.micros), error: message } });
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
  await audit(db, { ...by, action: "import.ai", entity: "brand", entityId: brandId, after: { jobId: id, fileName: file.name, cached: !!prep.cached, attempts: spent.attempts, costUsd: usd(spent.micros), products: preview.stats.products } });
  return { id, preview, cost: { usd: usd(spent.micros), inputTokens: spent.input, outputTokens: spent.output, attempts: spent.attempts, cached: !!prep.cached } };
}
