import { useState } from "react";
import { ApiError, get, type AuditEntry } from "../api";
import { BADGE_LABELS, DIETARY_LABELS, type Badge, type Dietary } from "@menu/core";
import { dateTime, money } from "../ui";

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
  const t = typeof s === "string" ? s.trim() : "";
  return !t ? "(empty)" : t.length > n ? `“${t.slice(0, n)}…”` : `“${t}”`;
};
const tags = (list: unknown, labels: Record<string, { en: string }>) => (Array.isArray(list) && list.length ? list.map((x) => labels[x]?.en ?? x).join(", ") : "none");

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
      return [{ text: after.copiedFrom ? "created the item as a copy" : "created the item" }];
    case "archive":
      return [{ text: "archived the item" }];
    case "photo.upload":
      return [{ text: "uploaded a new photo" }];
    case "photo.remove":
      return [{ text: "removed the photo" }];
    case "photo.focal":
    case "photo.frame":
      return [{ text: "adjusted the photo framing" }];
  }
  if ("archivedAt" in after) return [{ text: after.archivedAt ? "archived the item" : "restored the item from the archive" }];
  if ("restoredFrom" in after) return [{ text: "went back to an earlier published version" }];
  if ("removedFrom" in after) return [{ text: "removed it from a menu section" }];
  if ("categoryIds" in after) return [{ text: "changed its menu sections" }];
  if ("schedule" in after) return [{ text: after.schedule ? "changed the availability schedule" : "made it available all day" }];
  const out: HistoryLine[] = [];
  for (const k of Object.keys(after)) {
    const was = before[k];
    switch (k) {
      case "price":
        if (was !== after.price) out.push({ text: `changed the price ${money(was as number | null)} → ${money(after.price as number | null)}`, restore: typeof was === "number" ? { price: was } : undefined });
        break;
      case "sizes":
        out.push({ text: "changed size prices" });
        break;
      case "nameEn":
        out.push({ text: `renamed it ${clip(was)} → ${clip(after.nameEn)}`, restore: typeof was === "string" ? { nameEn: was } : undefined });
        break;
      case "nameAr":
        out.push({ text: `changed the Arabic name ${clip(was)} → ${clip(after.nameAr)}`, restore: typeof was === "string" ? { nameAr: was } : undefined });
        break;
      case "descriptionEn":
        out.push({ text: "edited the English description", restore: typeof was === "string" ? { descriptionEn: was } : undefined });
        break;
      case "descriptionAr":
        out.push({ text: "edited the Arabic description", restore: typeof was === "string" ? { descriptionAr: was } : undefined });
        break;
      case "badges":
        out.push({ text: `set tags to ${tags(after.badges, BADGE_LABELS)}`, restore: Array.isArray(was) ? { badges: was as Badge[] } : undefined });
        break;
      case "dietary":
        out.push({ text: `set dietary tags to ${tags(after.dietary, DIETARY_LABELS)}`, restore: Array.isArray(was) ? { dietary: was as Dietary[] } : undefined });
        break;
      case "sku":
      case "posRef":
        out.push({ text: `changed the ${k === "sku" ? "SKU" : "POS reference"}` });
        break;
      case "imageUrl":
        out.push({ text: "changed the image link" });
        break;
    }
  }
  return out.length ? out : [{ text: "edited the item" }];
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
          <p className="muted">Item history is visible to people with access to the Audit Log.</p>
        ) : state === "error" ? (
          <p className="muted">Couldn't load the history.</p>
        ) : null}
        {state !== "denied" && (
          <button type="button" className="link" disabled={state === "loading"} onClick={() => void load()}>
            {state === "loading" ? "Loading…" : "Show changes to this item"}
          </button>
        )}
      </>
    );

  if (!rows.length) return <p className="muted">No recorded changes yet.</p>;
  return (
    <>
      <ol className="history-list">
        {rows.flatMap((e) =>
          describe(e).map((line, i) => (
            <li key={`${e.id}:${i}`}>
              <span className="history-when">{dateTime(e.createdAt)}</span>
              <span>
                <strong>{e.actorName || e.actorEmail || "Someone"}</strong> {line.text}
                {line.restore && onRestore && (
                  <>
                    {" "}
                    <button type="button" className="link" onClick={() => onRestore(line.restore!)} title="Put the earlier value back in the form; nothing changes until you save">
                      Put back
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
          Older changes
        </button>
      )}
    </>
  );
}
