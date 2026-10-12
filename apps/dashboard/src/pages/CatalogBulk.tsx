import { Select } from "../Select";
import { useState } from "react";
import { BADGES, BADGE_LABELS, DIETARY, DIETARY_LABELS } from "@menu/core";
import { api, type EditorProduct, type Schedule } from "../api";
import { useSession } from "../session";
import { ScheduleEditor, cleanSchedule } from "../schedule";
import { money } from "../ui";
import { tagKeys } from "../catalogModel";
import { Dialog, nameOf, type Section } from "./CatalogEditor";
import { lang, t, tn, tr } from "../i18n";
import { usePriceChange } from "./Bulk";

/**
 * Changes to the items ticked in the Master Catalog. Prices go through the bulk endpoint, with a
 * preview of every new price first; the rest apply item by item, as the single-item editor does,
 * so every change is checked, audited and approved the same way.
 */

type Kind = "price" | "sections" | "tags" | "schedule" | "archive";
type Done = (msg: string) => void | Promise<void>;

export function BulkBar({ brandId, selected, products, sections, onClear, onDone }: { brandId: string; selected: string[]; products: Map<string, EditorProduct>; sections: Section[]; onClear: () => void; onDone: Done }) {
  const { can } = useSession();
  const [open, setOpen] = useState<Kind | null>(null);
  const items = selected.map((id) => products.get(id)).filter((p): p is EditorProduct => !!p);
  const done = async (msg: string) => {
    setOpen(null);
    await onDone(msg);
  };
  const props = { brandId, items, sections, onClose: () => setOpen(null), onDone: done };
  return (
    <>
      <div className="bulk-bar" role="region" aria-label={t("Bulk actions")}>
        <strong>{t("{n} selected", { n: items.length })}</strong>
        <span className="bulk-actions">
          {can("price.edit") && (
            <button type="button" onClick={() => setOpen("price")}>
              {t("Change price")}
            </button>
          )}
          {can("menu.edit") && (
            <button type="button" onClick={() => setOpen("sections")}>
              {t("Menu sections")}
            </button>
          )}
          {can("catalog.edit") && (
            <button type="button" onClick={() => setOpen("tags")}>
              {t("Tags")}
            </button>
          )}
          {can("catalog.edit") && (
            <button type="button" onClick={() => setOpen("schedule")}>
              {t("Availability schedule")}
            </button>
          )}
          {can("catalog.edit") && (
            <button type="button" className="ghost danger" onClick={() => setOpen("archive")}>
              {t("Archive")}
            </button>
          )}
        </span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={onClear}>
          {t("Clear selection")}
        </button>
      </div>
      {open === "price" && <BulkPrice {...props} />}
      {open === "sections" && <BulkSections {...props} />}
      {open === "tags" && <BulkTags {...props} />}
      {open === "schedule" && <BulkSchedule {...props} />}
      {open === "archive" && <BulkArchive {...props} />}
    </>
  );
}

type Props = { brandId: string; items: EditorProduct[]; sections: Section[]; onClose: () => void; onDone: Done };

/** Run one request per item, in order, reporting progress; stops at the first refusal. */
function useEach() {
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const each = async (items: EditorProduct[], fn: (p: EditorProduct) => Promise<unknown> | null) => {
    setBusy(true);
    setError(null);
    let n = 0;
    try {
      for (const p of items) {
        setProgress(t("Saving {n} of {total}…", { n: n + 1, total: items.length }));
        const call = fn(p);
        if (call) await call;
        n++;
      }
      return n;
    } catch (e) {
      const name = nameOf(items[n]!.name);
      const reason = e instanceof Error ? tr(e.message) : String(e);
      setError(n ? tn(n, "{n} saved, then \"{name}\" was refused: {reason}", "{n} saved, then \"{name}\" was refused: {reason}", { name, reason }) : t("\"{name}\" was refused: {reason}", { name, reason }));
      return null;
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  return { each, busy, error, setError, progress };
}

type PriceLine = { productId: string; name: { en: string; ar: string }; before: number | null; after: number | null; sizes: { before: number; after: number }[] };

function BulkPrice({ brandId, items, onClose, onDone }: Props) {
  const { change, ui } = usePriceChange();
  const [preview, setPreview] = useState<PriceLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const call = async (dryRun: boolean) => {
    if (!change) return setError(t("Type an amount first."));
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ changes: PriceLine[]; unchanged: number }>("POST", `/brands/${brandId}/bulk/prices`, { productIds: items.map((p) => p.id), change, dryRun });
      if (dryRun) setPreview(r.changes);
      else await onDone(tn(r.changes.length, "Changed {n} master price. Price changes need approval, then reach guests after each branch publishes.", "Changed {n} master prices. Price changes need approval, then reach guests after each branch publishes."));
    } catch (e) {
      setError(e instanceof Error ? tr(e.message) : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={tn(items.length, "Change price · {n} item", "Change price · {n} items")} onClose={onClose} onSubmit={() => void call(!preview)} busy={busy} error={error} submitLabel={preview ? tn(preview.length, "Apply to {n} item", "Apply to {n} items") : t("Preview")}>
      <div onChange={() => setPreview(null)}>{ui}</div>
      <small className="muted">{t("Sizes move with the item's price. Choice and extra prices stay as they are. Branch overrides are not touched.")}</small>
      {preview && (
        <div className="preview-list">
          {preview.length === 0 ? (
            <p className="muted">{t("No price would change.")}</p>
          ) : (
            <table className="table ledger">
              <tbody>
                {preview.map((x) => (
                  <tr key={x.productId}>
                    <td>{nameOf(x.name)}</td>
                    <td className="num muted">{money(x.before)}</td>
                    <td className="num">{lang() === "ar" ? "←" : "→"} {money(x.after)}</td>
                    <td className="muted small">{x.sizes.length ? tn(x.sizes.length, "{n} size too", "{n} sizes too") : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </Dialog>
  );
}

function BulkSections({ items, sections, onClose, onDone }: Props) {
  const [mode, setMode] = useState<"add" | "remove">("add");
  const [sectionId, setSectionId] = useState(sections[0]?.id ?? "");
  const { each, busy, error, progress } = useEach();
  const section = sections.find((s) => s.id === sectionId);
  const where = (p: EditorProduct) => sections.filter((s) => s.productIds.includes(p.id)).map((s) => s.id);
  const touched = items.filter((p) => (mode === "add" ? !where(p).includes(sectionId) : where(p).includes(sectionId)));
  const submit = async () => {
    const n = await each(touched, (p) => api("PUT", `/products/${p.id}/sections`, { categoryIds: mode === "add" ? [...where(p), sectionId] : where(p).filter((x) => x !== sectionId) }));
    const name = section ? nameOf(section.name) : t("the section");
    if (n !== null)
      await onDone(
        mode === "add"
          ? tn(n, "Added {n} item to {section}. Guests see it after each branch publishes.", "Added {n} items to {section}. Guests see it after each branch publishes.", { section: name })
          : tn(n, "Removed {n} item from {section}. Guests see it after each branch publishes.", "Removed {n} items from {section}. Guests see it after each branch publishes.", { section: name }),
      );
  };
  return (
    <Dialog title={tn(items.length, "Menu sections · {n} item", "Menu sections · {n} items")} onClose={onClose} onSubmit={submit} busy={busy || !touched.length} error={error} submitLabel={progress ?? (mode === "add" ? tn(touched.length, "Add {n} item", "Add {n} items") : tn(touched.length, "Remove {n} item", "Remove {n} items"))}>
      <div className="segmented" role="group" aria-label={t("Add or remove")}>
        <button type="button" className={mode === "add" ? "on" : ""} aria-pressed={mode === "add"} onClick={() => setMode("add")}>
          {t("Add to section")}
        </button>
        <button type="button" className={mode === "remove" ? "on" : ""} aria-pressed={mode === "remove"} onClick={() => setMode("remove")}>
          {t("Remove from section")}
        </button>
      </div>
      <label>
        {t("Section")}
        <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
          {sections.map((s) => (
            <option key={s.id} value={s.id}>
              {nameOf(s.name)}
            </option>
          ))}
        </Select>
      </label>
      <small className="muted">
        {mode === "add"
          ? tn(items.length - touched.length, "{n} item already is there. Items keep their other sections.", "{n} items already are there. Items keep their other sections.")
          : t("Items stay in the catalog and in their other sections. An item left in no section is hidden from guests.")}
      </small>
    </Dialog>
  );
}

function BulkTags({ items, onClose, onDone }: Props) {
  const l = lang() === "ar" ? "ar" : "en";
  const all = [...BADGES.map((b) => ({ key: b, label: BADGE_LABELS[b][l], kind: "badges" as const })), ...DIETARY.map((d) => ({ key: d, label: DIETARY_LABELS[d][l], kind: "dietary" as const }))];
  const [plan, setPlan] = useState<Record<string, "" | "add" | "remove">>({});
  const { each, busy, error, progress } = useEach();
  const next = (p: EditorProduct, kind: "badges" | "dietary") => {
    const have = new Set<string>(p[kind] ?? []);
    for (const t of all.filter((t) => t.kind === kind)) {
      if (plan[t.key] === "add") have.add(t.key);
      if (plan[t.key] === "remove") have.delete(t.key);
    }
    return all.filter((t) => t.kind === kind && have.has(t.key)).map((t) => t.key);
  };
  const changes = (p: EditorProduct) => {
    const body: Record<string, unknown> = {};
    const was: Record<string, unknown> = {};
    for (const kind of ["badges", "dietary"] as const) {
      const after = next(p, kind);
      if (after.join() !== (p[kind] ?? []).join()) {
        body[kind] = after;
        was[kind] = p[kind] ?? [];
      }
    }
    return Object.keys(body).length ? { ...body, was } : null;
  };
  const touched = items.filter((p) => changes(p));
  const submit = async () => {
    const n = await each(touched, (p) => api("PATCH", `/products/${p.id}`, changes(p)));
    if (n !== null) await onDone(tn(n, "Updated tags on {n} item. Guests see it after each branch publishes.", "Updated tags on {n} items. Guests see it after each branch publishes."));
  };
  return (
    <Dialog title={tn(items.length, "Tags · {n} item", "Tags · {n} items")} onClose={onClose} onSubmit={submit} busy={busy || !touched.length} error={error} submitLabel={progress ?? tn(touched.length, "Update {n} item", "Update {n} items")}>
      <table className="table ledger">
        <tbody>
          {all.map((tag) => {
            const have = items.filter((p) => tagKeys(p).includes(tag.key)).length;
            return (
              <tr key={tag.key}>
                <td>
                  {tag.label} <small className="muted">{t("· on {have} of {total}", { have, total: items.length })}</small>
                </td>
                <td className="actions">
                  <div className="segmented" role="group" aria-label={tag.label}>
                    {(["", "add", "remove"] as const).map((v) => (
                      <button key={v} type="button" className={(plan[tag.key] ?? "") === v ? "on" : ""} aria-pressed={(plan[tag.key] ?? "") === v} onClick={() => setPlan((x) => ({ ...x, [tag.key]: v }))}>
                        {v === "" ? t("Leave") : v === "add" ? t("Add") : t("Remove")}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Dialog>
  );
}

function BulkSchedule({ items, onClose, onDone }: Props) {
  const [always, setAlways] = useState(false);
  const [schedule, setSchedule] = useState<Schedule>({});
  const { each, busy, error, progress } = useEach();
  const submit = async () => {
    const next = always ? null : cleanSchedule(schedule);
    const n = await each(items, (p) => api("PUT", `/products/${p.id}/schedule`, { schedule: next }));
    if (n !== null)
      await onDone(
        next
          ? tn(n, "Set the availability schedule on {n} item. Guests see it after each branch publishes.", "Set the availability schedule on {n} items. Guests see it after each branch publishes.")
          : tn(n, "Made always available: {n} item. Guests see it after each branch publishes.", "Made always available: {n} items. Guests see it after each branch publishes."),
      );
  };
  return (
    <Dialog title={tn(items.length, "Availability schedule · {n} item", "Availability schedule · {n} items")} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={progress ?? tn(items.length, "Apply to {n} item", "Apply to {n} items")}>
      <p className="muted">{t("Replaces each item's schedule. Outside these hours guests don't see the item, in every branch's local time.")}</p>
      <label className="check">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        {t("Always available (clear the schedule)")}
      </label>
      {!always && <ScheduleEditor value={schedule} onChange={setSchedule} />}
    </Dialog>
  );
}

function BulkArchive({ items, onClose, onDone }: Props) {
  const { each, busy, error, progress } = useEach();
  const submit = async () => {
    const n = await each(items, (p) => api("POST", `/products/${p.id}/archive`));
    if (n !== null) await onDone(tn(n, "Archived {n} item. It leaves every branch menu on the next publish; restore it from Archived.", "Archived {n} items. They leave every branch menu on the next publish; restore them from Archived."));
  };
  return (
    <Dialog title={tn(items.length, "Archive {n} item?", "Archive {n} items?")} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={progress ?? tn(items.length, "Archive {n} item", "Archive {n} items")} danger>
      <p>{t("They leave every branch's menu on the next publish. Their history is kept, and you can restore them from Archived at the bottom of the catalog.")}</p>
      <ul className="compact-list">
        {items.slice(0, 8).map((p) => (
          <li key={p.id}>{nameOf(p.name)}</li>
        ))}
        {items.length > 8 && <li className="muted">{t("and {n} more", { n: items.length - 8 })}</li>}
      </ul>
    </Dialog>
  );
}
