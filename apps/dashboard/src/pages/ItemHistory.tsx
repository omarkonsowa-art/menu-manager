import { useState } from "react";
import { ApiError, get, type AuditEntry } from "../api";
import { BADGE_LABELS, DIETARY_LABELS, type Badge, type Dietary } from "@menu/core";
import { dateTime, money } from "../ui";
import { lang, t } from "../i18n";

interface Entry extends AuditEntry {
  actorName?: string | null;
  actorEmail?: string | null;
}

/** Fields the drawer can put back as they were, for the person to review and save. */
export type Restorable = { nameEn: string } | { nameAr: string } | { descriptionEn: string } | { descriptionAr: string } | { price: number } | { badges: Badge[] } | { dietary: Dietary[] };

export interface HistoryLine {
  text: string;
  restore?: Restorable;
}

const clip = (s: unknown, n = 40) => {
  const text = typeof s === "string" ? s.trim() : "";
  return !text ? t("(empty)") : text.length > n ? `“${text.slice(0, n)}…”` : `“${text}”`;
};
const tags = (list: unknown, labels: Record<string, { en: string; ar: string }>) =>
  Array.isArray(list) && list.length ? list.map((x) => labels[x]?.[lang() === "ar" ? "ar" : "en"] ?? x).join(t(", ")) : t("none");

/**
 * One audit entry as plain sentences ("changed the price EGP 250 → EGP 270"). Each keeps what the
 * field was before, so the drawer can offer to put it back: restoring is an ordinary edit the
 * person reviews and saves, and lands in this history like any other.
 */
export function describe(e: Entry): HistoryLine[] {
  const before = (e.before ?? {}) as Record<string, unknown>;
  const after = (e.after ?? {}) as Record<string, unknown>;
  switch (e.action) {
    case "create":
      return [{ text: after.copiedFrom ? t("created the item as a copy") : t("created the item") }];
    case "archive":
      return [{ text: t("archived the item") }];
    case "photo.upload":
      return [{ text: t("uploaded a new photo") }];
    case "photo.remove":
      return [{ text: t("removed the photo") }];
    case "photo.focal":
    case "photo.frame":
      return [{ text: t("adjusted the photo framing") }];
  }
  if ("archivedAt" in after) return [{ text: after.archivedAt ? t("archived the item") : t("restored the item from the archive") }];
  if ("restoredFrom" in after) return [{ text: t("went back to an earlier published version") }];
  if ("removedFrom" in after) return [{ text: t("removed it from a menu section") }];
  if ("categoryIds" in after) return [{ text: t("changed its menu sections") }];
  if ("schedule" in after) return [{ text: after.schedule ? t("changed the availability schedule") : t("made it available all day") }];
  const out: HistoryLine[] = [];
  for (const k of Object.keys(after)) {
    const was = before[k];
    switch (k) {
      case "price":
        if (was !== after.price) out.push({ text: t("changed the price {from} → {to}", { from: money(was as number | null), to: money(after.price as number | null) }), restore: typeof was === "number" ? { price: was } : undefined });
        break;
      case "sizes":
        out.push({ text: t("changed size prices") });
        break;
      case "nameEn":
        out.push({ text: t("renamed it {from} → {to}", { from: clip(was), to: clip(after.nameEn) }), restore: typeof was === "string" ? { nameEn: was } : undefined });
        break;
      case "nameAr":
        out.push({ text: t("changed the Arabic name {from} → {to}", { from: clip(was), to: clip(after.nameAr) }), restore: typeof was === "string" ? { nameAr: was } : undefined });
        break;
      case "descriptionEn":
        out.push({ text: t("edited the English description"), restore: typeof was === "string" ? { descriptionEn: was } : undefined });
        break;
      case "descriptionAr":
        out.push({ text: t("edited the Arabic description"), restore: typeof was === "string" ? { descriptionAr: was } : undefined });
        break;
      case "badges":
        out.push({ text: t("set tags to {tags}", { tags: tags(after.badges, BADGE_LABELS) }), restore: Array.isArray(was) ? { badges: was as Badge[] } : undefined });
        break;
      case "dietary":
        out.push({ text: t("set dietary tags to {tags}", { tags: tags(after.dietary, DIETARY_LABELS) }), restore: Array.isArray(was) ? { dietary: was as Dietary[] } : undefined });
        break;
      case "sku":
      case "posRef":
        out.push({ text: k === "sku" ? t("changed the SKU") : t("changed the POS reference") });
        break;
      case "imageUrl":
        out.push({ text: t("changed the image link") });
        break;
    }
  }
  return out.length ? out : [{ text: t("edited the item") }];
}

const PAGE = 20;

/** The item's own history, loaded when asked for. Needs audit access, like the Audit Log. */
export function ItemHistory({ productId, onRestore }: { productId: string; onRestore?: (value: Restorable) => void }) {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "denied" | "error" | "end">("idle");

  const load = async (before?: string) => {
    setState("loading");
    try {
      const q = new URLSearchParams({ entity: "product", entityId: productId, limit: String(PAGE) });
      if (before) q.set("before", before);
      const next = await get<Entry[]>(`/audit?${q}`);
      setRows((r) => [...(before ? (r ?? []) : []), ...next]);
      setState(next.length < PAGE ? "end" : "idle");
    } catch (e) {
      setState(e instanceof ApiError && e.status === 403 ? "denied" : "error");
    }
  };

  if (!rows)
    return (
      <>
        {state === "denied" ? (
          <p className="muted">{t("Item history is visible to people with access to the Audit Log.")}</p>
        ) : state === "error" ? (
          <p className="muted">{t("Couldn't load the history.")}</p>
        ) : null}
        {state !== "denied" && (
          <button type="button" className="link" disabled={state === "loading"} onClick={() => void load()}>
            {state === "loading" ? t("Loading…") : t("Show changes to this item")}
          </button>
        )}
      </>
    );

  if (!rows.length) return <p className="muted">{t("No recorded changes yet.")}</p>;
  return (
    <>
      <ol className="history-list">
        {rows.flatMap((e) =>
          describe(e).map((line, i) => (
            <li key={`${e.id}:${i}`}>
              <span className="history-when">{dateTime(e.createdAt)}</span>
              <span>
                <strong>{e.actorName || e.actorEmail || t("Someone")}</strong> {line.text}
                {line.restore && onRestore && (
                  <>
                    {" "}
                    <button type="button" className="link" onClick={() => onRestore(line.restore!)} title={t("Put the earlier value back in the form; nothing changes until you save")}>
                      {t("Put back")}
                    </button>
                  </>
                )}
              </span>
            </li>
          )),
        )}
      </ol>
      {state === "idle" && (
        <button type="button" className="link" onClick={() => void load(rows.at(-1)!.createdAt)}>
          {t("Older changes")}
        </button>
      )}
    </>
  );
}
