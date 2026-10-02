import type { Batch } from "@menu/analytics";

/** Mirrors @menu/analytics-server's IngestMessage; the guest worker must not import server code. */
export interface IngestMessage {
  batch: Batch;
  received_at: number;
  ip?: string;
  country?: string;
  city?: string;
  device_class?: "phone" | "tablet" | "desktop";
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_EVENTS = 100;
/** Link previewers and crawlers; most never run the collector, this catches the ones that do. */
const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|lighthouse/i;

function deviceClass(ua: string): IngestMessage["device_class"] {
  if (/ipad|tablet|(android(?!.*mobile))/i.test(ua)) return "tablet";
  if (/mobi|iphone|android/i.test(ua)) return "phone";
  return "desktop";
}

/**
 * POST /a/events: light checks only, then onto the queue. Always answers fast; the full
 * validation, de-duplication and storage happen behind the queue.
 */
export async function acceptEvents(req: Request, queue: Queue<IngestMessage> | undefined): Promise<Response> {
  const ua = req.headers.get("user-agent") ?? "";
  if (BOT_UA.test(ua)) return new Response(null, { status: 204 });
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  let batch: Batch;
  try {
    batch = JSON.parse(text) as Batch;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!Array.isArray(batch?.events) || batch.events.length === 0 || batch.events.length > MAX_EVENTS) return new Response(null, { status: 400 });
  if (!queue) return new Response(null, { status: 204 });
  const cf = (req as Request & { cf?: { country?: string; city?: string } }).cf;
  await queue.send({
    batch,
    received_at: Date.now(),
    ip: req.headers.get("cf-connecting-ip") ?? undefined,
    country: cf?.country,
    city: cf?.city,
    device_class: deviceClass(ua),
  });
  return new Response(null, { status: 204 });
}

export async function forwardToIngest(messages: IngestMessage[], env: { INGEST?: Fetcher; INGEST_URL?: string; INGEST_TOKEN?: string }): Promise<void> {
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.INGEST_TOKEN ?? ""}` },
    body: JSON.stringify(messages),
  };
  const url = env.INGEST_URL ?? "https://ingest/internal/ingest";
  const res = env.INGEST ? await env.INGEST.fetch(url, init) : await fetch(url, init);
  if (!res.ok) throw new Error(`ingest answered ${res.status}`);
}
