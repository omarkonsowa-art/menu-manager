import { ActiveClock } from "./active-clock";
import { uuidv7 } from "./ids";
import { isUnrelated, normalizeQuery, sanitizeQuery } from "./normalize";
import { RULES_V1 } from "./rules";
import type { AnalyticsEvent, Batch, StorageMode } from "./types";

export interface CollectorOptions {
  /** Where batches are POSTed. */
  endpoint: string;
}

export interface CollectorApi {
  /**
   * Call from the click/keyboard handler that opens a dish's detail. Returns false if ignored.
   * `promotionId` = the promotion whose price the card showed, from the published snapshot.
   * `tapped` = the handler's event was the guest's own tap (`event.isTrusted`). Without it, the open
   * counts only within the deliberate window of a tap seen page-wide, which iPhone Safari can miss.
   */
  detailOpened(productId: string, placementId?: string, opts?: { promotionId?: string; source?: "promotion" | "list"; tapped?: boolean }): boolean;
  /** Guest changed a dish's quantity in their Order list (a reminder list, never an order). */
  listChanged(productId: string, quantityDelta: number, opts?: { variantId?: string; promotionId?: string }): void;
  /** Guest opened their Order list. */
  listOpened(): void;
  /** Guest tapped an actionable promotion banner. Returns false if not a deliberate tap (`tapped` as for detailOpened). */
  promotionClicked(promotionId: string, opts?: { tapped?: boolean }): boolean;
  /** Call when the dish detail closes. */
  detailClosed(): void;
  /** Send everything queued now. */
  flush(): Promise<void>;
  stop(): void;
}

type Fields = Partial<Omit<AnalyticsEvent, "event_id" | "name">>;

const KEYS = { visitor: "menu_vid", session: "menu_sid", staff: "menu_staff", optOut: "menu_measure", seen: "menu_seen" } as const;

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

const localDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** Browser id: random, first-party, 180 days from the last visit. Null when storage is refused. */
function visitorId(now: number): { id: string | null; mode: StorageMode } {
  return safe<{ id: string | null; mode: StorageMode }>(
    () => {
      const ttl = RULES_V1.visitorIdDays * 86_400_000;
      const stored = JSON.parse(localStorage.getItem(KEYS.visitor) ?? "null") as { id: string; exp: number } | null;
      const id = stored && stored.exp > now ? stored.id : uuidv7(now);
      localStorage.setItem(KEYS.visitor, JSON.stringify({ id, exp: now + ttl }));
      return { id, mode: "persistent" as StorageMode };
    },
    { id: null, mode: safe(() => (sessionStorage.setItem("menu_probe", "1"), "session_only" as StorageMode), "none" as StorageMode) },
  );
}

/** Session: ends after 30 minutes without events, and at local midnight. */
function sessionId(now: number): string {
  return safe(() => {
    const s = JSON.parse(sessionStorage.getItem(KEYS.session) ?? "null") as { id: string; last: number; day: string } | null;
    const id = s && now - s.last < RULES_V1.sessionIdleMs && s.day === localDay(now) ? s.id : uuidv7(now);
    sessionStorage.setItem(KEYS.session, JSON.stringify({ id, last: now, day: localDay(now) }));
    if (!s || s.id !== id) sessionStorage.removeItem(KEYS.seen);
    return id;
  }, uuidv7(now));
}

/**
 * Guest-side collector for the measurement rules in the analytics spec. It reads the menu's own
 * markup (`#menu-meta`, `[data-product-id]`, `[data-category-id]`, `#q`) and never blocks it:
 * every failure is swallowed and events are sent after the menu has rendered.
 */
export function startCollector(opts: CollectorOptions): CollectorApi {
  const noop: CollectorApi = { detailOpened: () => false, detailClosed() {}, listChanged() {}, listOpened() {}, promotionClicked: () => false, flush: async () => {}, stop() {} };
  if (safe(() => localStorage.getItem(KEYS.optOut) === "off", false)) return noop;
  const metaEl = document.getElementById("menu-meta");
  if (!metaEl) return noop;
  const meta = JSON.parse(metaEl.textContent ?? "{}") as { publicationId: string; branchId: string; brandId: string; qrId?: string };

  const mono = () => performance.now();
  const visitor = visitorId(Date.now());
  const pageInstance = uuidv7();
  const internal = safe(() => localStorage.getItem(KEYS.staff) === "1", false);
  const seen = new Set<string>(safe(() => JSON.parse(sessionStorage.getItem(KEYS.seen) ?? "[]") as string[], []));
  const remember = (key: string) => {
    seen.add(key);
    safe(() => sessionStorage.setItem(KEYS.seen, JSON.stringify([...seen])), undefined);
  };

  // ---- transport ----
  let queue: AnalyticsEvent[] = [];
  let retryMs = 2000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> | null = null;

  const send = async (): Promise<void> => {
    if (sending) await sending;
    if (!queue.length) return;
    const events = queue;
    queue = [];
    const batch: Batch = { sent_at: Date.now(), events };
    sending = fetch(opts.endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch), keepalive: true })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        retryMs = 2000;
      })
      .catch(() => {
        // Same events, same ids: the server drops any copy it already has.
        queue = events.concat(queue);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void send(), retryMs);
        retryMs = Math.min(retryMs * 2, 60_000);
      })
      .finally(() => {
        sending = null;
      });
    await sending;
  };

  const beacon = () => {
    if (!queue.length) return;
    const body = JSON.stringify({ sent_at: Date.now(), events: queue } satisfies Batch);
    if (safe(() => navigator.sendBeacon(opts.endpoint, new Blob([body], { type: "application/json" })), false)) queue = [];
  };

  const emit = (name: AnalyticsEvent["name"], fields: Fields = {}) => {
    const now = Date.now();
    queue.push({
      event_id: uuidv7(now),
      name,
      schema_version: 1,
      rule_version: RULES_V1.version,
      occurred_at: now,
      page_instance_id: pageInstance,
      session_id: sessionId(now),
      visitor_id: visitor.id,
      storage_mode: visitor.mode,
      publication_id: meta.publicationId,
      branch_id: meta.branchId,
      brand_id: meta.brandId,
      qr_id: meta.qrId ?? null,
      locale: document.documentElement.lang,
      ...(internal ? { internal: true } : {}),
      ...fields,
    });
    if (queue.length >= RULES_V1.batchSize) void send();
  };

  // ---- engaged time ----
  const clock = new ActiveClock(mono(), document.visibilityState === "visible");
  const flushActive = () => {
    const ms = clock.take(mono());
    if (ms > 0) emit("active_time", { active_ms: ms });
  };
  const onInput = () => clock.input(mono());
  const inputEvents = ["pointerdown", "touchstart", "scroll", "wheel", "keydown"] as const;
  for (const t of inputEvents) addEventListener(t, onInput, { capture: true, passive: true });
  const activeTimer = setInterval(() => {
    flushActive();
    void send();
  }, RULES_V1.activeDeltaMs);

  // ---- overlays (dish detail) pause exposure timers ----
  let detail: { openId: string; productId: string; openedAt: number } | null = null;
  const exposurePaused = () => document.visibilityState !== "visible" || detail !== null;

  // ---- impressions ----
  const qualifying = new Map<Element, boolean>();
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const stopTimer = (el: Element) => {
    clearTimeout(timers.get(el));
    timers.delete(el);
  };
  /** The offer a banner shows: `data-promotion-id`, or the menu's offer banners' `data-go-promo`. */
  const bannerPromo = (el: HTMLElement) => el.dataset.promotionId ?? el.dataset.goPromo;
  /** Dish cards count once per dish; promotion banners once per promotion. */
  const exposureKey = (el: HTMLElement) => (el.dataset.productId ? `i:${el.dataset.productId}` : `p:${bannerPromo(el)}`);
  const startTimer = (el: Element) => {
    const card = el as HTMLElement;
    const key = exposureKey(card);
    if (seen.has(key) || timers.has(el) || exposurePaused()) return;
    timers.set(
      el,
      setTimeout(() => {
        timers.delete(el);
        if (exposurePaused() || !qualifying.get(el) || seen.has(key)) return;
        remember(key);
        const promoId = card.dataset.productId ? card.dataset.promotionId : bannerPromo(card);
        const promo = promoId ? { promotion_id: promoId } : {};
        if (card.dataset.productId) emit("item_impression", { product_id: card.dataset.productId, placement_id: card.dataset.placementId, ...promo });
        else emit("promotion_impression", promo);
      }, RULES_V1.impressionMs),
    );
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const q =
          e.isIntersecting &&
          (e.intersectionRatio >= RULES_V1.impressionRatio || e.intersectionRect.height >= innerHeight * RULES_V1.impressionViewportFallback);
        qualifying.set(e.target, q);
        if (q) startTimer(e.target);
        else stopTimer(e.target);
      }
    },
    { threshold: [0, 0.25, 0.5, 0.75, 1] },
  );
  // Cards and banners in the page, not the copies inside an open dish or Order sheet.
  const EXPOSABLE = "[data-product-id], [data-promotion-id]:not([data-product-id]), [data-go-promo]:not([data-product-id])";
  const exposable = (root: Element | Document) =>
    [...(root instanceof Element && root.matches(EXPOSABLE) ? [root] : []), ...root.querySelectorAll(EXPOSABLE)].filter((el) => !el.closest('[role="dialog"]'));
  exposable(document).forEach((el) => io.observe(el));
  // The page redraws its sections (switching language, reloading data), so follow cards as they come and go.
  new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => n instanceof Element && exposable(n).forEach((el) => io.observe(el)));
      r.removedNodes.forEach(
        (n) =>
          n instanceof Element &&
          exposable(n).forEach((el) => {
            io.unobserve(el);
            stopTimer(el);
            qualifying.delete(el);
          }),
      );
    }
  }).observe(document.body, { childList: true, subtree: true });
  // The footer's Privacy link follows the language the guest switches to in place.
  const privacyLink = () => {
    const a = document.getElementById("privacy");
    const label = a?.dataset[document.documentElement.lang === "ar" ? "ar" : "en"];
    if (a && label && a.textContent !== label) a.textContent = label;
  };
  new MutationObserver(privacyLink).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  const pauseExposure = () => {
    for (const el of [...timers.keys()]) stopTimer(el);
    category = null;
  };
  const resumeExposure = () => {
    for (const [el, q] of qualifying) if (q && !(el as HTMLElement).closest("[hidden]")) startTimer(el);
  };

  // ---- category views ----
  let category: { id: string; since: number } | null = null;
  const categoryTimer = setInterval(() => {
    if (exposurePaused()) {
      category = null;
      return;
    }
    const line = innerHeight * RULES_V1.readingLine;
    const section = [...document.querySelectorAll<HTMLElement>("[data-category-id]")].find((s) => {
      if (s.hidden) return false;
      const r = s.getBoundingClientRect();
      return r.top <= line && r.bottom > line;
    });
    const hasCard = section && [...section.querySelectorAll("[data-product-id]")].some((c) => qualifying.get(c));
    if (!section || !hasCard) {
      category = null;
      return;
    }
    const id = section.dataset.categoryId!;
    const now = mono();
    if (!category || category.id !== id) category = { id, since: now };
    else if (now - category.since >= RULES_V1.categoryMs && !seen.has(`c:${id}`)) {
      remember(`c:${id}`);
      emit("category_view", { category_id: id });
    }
  }, 200);

  // ---- deliberate actions ----
  let lastDeliberate = -Infinity;
  const onDeliberate = (e: Event) => {
    if (!e.isTrusted) return;
    if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return;
    lastDeliberate = mono();
  };
  addEventListener("click", onDeliberate, { capture: true });
  addEventListener("keydown", onDeliberate, { capture: true });
  const onNavClick = (e: Event) => {
    const a = (e.target as Element | null)?.closest?.("nav a[href^='#']");
    if (a) emit("category_select", { category_id: a.getAttribute("href")!.slice(1) });
    if ((e.target as Element | null)?.closest?.("a.lang")) emit("language_switch");
  };
  addEventListener("click", onNavClick);

  // ---- search ----
  const input = document.getElementById("q") as HTMLInputElement | null;
  const unavailable = safe(() => JSON.parse(document.getElementById("menu-unavailable")?.textContent ?? "[]") as string[], []);
  let episode: { id: string; lastNorm: string; lastCount: number } | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const commitSearch = () => {
    clearTimeout(searchTimer);
    if (!input) return;
    const raw = input.value.trim().toLowerCase();
    const norm = normalizeQuery(raw);
    if (!norm) {
      episode = null;
      return;
    }
    if (norm.length < RULES_V1.searchMinChars) return;
    const count = document.querySelectorAll("[data-product-id]:not([hidden])").length;
    if (episode && episode.lastNorm === norm && episode.lastCount === count) return;
    if (!episode || isUnrelated(episode.lastNorm, norm)) episode = { id: uuidv7(), lastNorm: norm, lastCount: count };
    episode.lastNorm = norm;
    episode.lastCount = count;
    emit("search_query", {
      episode_id: episode.id,
      query_norm: sanitizeQuery(norm),
      result_count: count,
      ...(count === 0 ? { reason: unavailable.some((n) => n.includes(raw)) ? ("unavailable" as const) : ("no_match" as const) } : {}),
    });
  };
  const onSearchInput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(commitSearch, RULES_V1.searchPauseMs);
  };
  const onSearchKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") commitSearch();
  };
  input?.addEventListener("input", onSearchInput);
  input?.addEventListener("keydown", onSearchKey);

  // ---- page lifecycle ----
  const onVisibility = () => {
    const visible = document.visibilityState === "visible";
    clock.setVisible(visible, mono());
    if (visible) resumeExposure();
    else {
      pauseExposure();
      flushActive();
      beacon();
    }
  };
  const onPageHide = () => {
    flushActive();
    beacon();
  };
  document.addEventListener("visibilitychange", onVisibility);
  addEventListener("pagehide", onPageHide);

  emit("menu_open");

  return {
    detailOpened(productId, placementId, opts = {}) {
      const now = mono();
      if (detail || (!opts.tapped && now - lastDeliberate > RULES_V1.deliberateWindowMs)) return false;
      const fromSearch = !opts.source && episode !== null && !!input?.value.trim();
      detail = { openId: uuidv7(), productId, openedAt: now };
      pauseExposure();
      emit("item_open", {
        product_id: productId,
        placement_id: placementId,
        open_id: detail.openId,
        source: opts.source ?? (fromSearch ? "search" : "card"),
        ...(fromSearch ? { episode_id: episode!.id } : {}),
        ...(opts.promotionId ? { promotion_id: opts.promotionId } : {}),
      });
      if (fromSearch) episode = null;
      return true;
    },
    detailClosed() {
      if (!detail) return;
      const duration = Math.round(mono() - detail.openedAt);
      emit("item_close", { product_id: detail.productId, open_id: detail.openId, duration_ms: duration, quick_close: duration < RULES_V1.quickCloseMs });
      detail = null;
      resumeExposure();
    },
    listChanged(productId, quantityDelta, opts = {}) {
      if (!quantityDelta) return;
      emit(quantityDelta > 0 ? "list_add" : "list_remove", {
        product_id: productId,
        quantity_delta: quantityDelta,
        ...(opts.variantId ? { variant_id: opts.variantId } : {}),
        ...(opts.promotionId ? { promotion_id: opts.promotionId } : {}),
      });
    },
    listOpened() {
      emit("list_open");
    },
    promotionClicked(promotionId, opts = {}) {
      if (!opts.tapped && mono() - lastDeliberate > RULES_V1.deliberateWindowMs) return false;
      emit("promotion_click", { promotion_id: promotionId });
      return true;
    },
    async flush() {
      flushActive();
      await send();
      if (sending) await sending;
    },
    stop() {
      clearInterval(activeTimer);
      clearInterval(categoryTimer);
      clearTimeout(retryTimer);
      clearTimeout(searchTimer);
      pauseExposure();
      io.disconnect();
      for (const t of inputEvents) removeEventListener(t, onInput, { capture: true });
      removeEventListener("click", onDeliberate, { capture: true });
      removeEventListener("keydown", onDeliberate, { capture: true });
      removeEventListener("click", onNavClick);
      input?.removeEventListener("input", onSearchInput);
      input?.removeEventListener("keydown", onSearchKey);
      document.removeEventListener("visibilitychange", onVisibility);
      removeEventListener("pagehide", onPageHide);
    },
  };
}
