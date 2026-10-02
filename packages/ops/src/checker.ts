export interface UptimeTarget {
  branchId: string;
  url: string;
  livePublicationId: string | null;
}

export interface CheckResult {
  checkedAt: string;
  branchId: string;
  url: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  servedPublicationId: string | null;
  livePublicationId: string | null;
  error: string | null;
}

const PUBLICATION = /"publicationId"\s*:\s*"([^"]+)"/;

/**
 * Load each branch's public menu through its QR link the way a guest's phone would, and say whether it
 * worked: a 200 within the timeout that is a real menu page (it carries the menu's publication id), not
 * an error page that happens to answer 200. Up = within 10 s by default; a menu slower than that is down
 * for a guest.
 */
export async function checkMenus(targets: UptimeTarget[], opts: { fetch?: typeof fetch; timeoutMs?: number; now?: () => number } = {}): Promise<CheckResult[]> {
  const f = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return Promise.all(
    targets.map(async (t): Promise<CheckResult> => {
      const started = now();
      const base = { checkedAt: new Date(started).toISOString(), branchId: t.branchId, url: t.url, livePublicationId: t.livePublicationId };
      try {
        const res = await f(t.url, { headers: { "user-agent": "menu-uptime-check/1", "accept-language": "ar" }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
        const html = await res.text();
        const latencyMs = now() - started;
        const served = html.match(PUBLICATION)?.[1] ?? null;
        const ok = res.status === 200 && !!served;
        return { ...base, ok, status: res.status, latencyMs, servedPublicationId: served, error: ok ? null : res.status === 200 ? "page has no menu" : `HTTP ${res.status}` };
      } catch (e) {
        return { ...base, ok: false, status: 0, latencyMs: now() - started, servedPublicationId: null, error: e instanceof Error ? e.message.slice(0, 200) : String(e) };
      }
    }),
  );
}
