import { Select } from "../Select";
import { useState } from "react";
import { BADGES, BADGE_LABELS, DIETARY, DIETARY_LABELS } from "@menu/core";
import { api, type EditorProduct, type Schedule } from "../api";
import { useSession } from "../session";
import { ScheduleEditor, cleanSchedule } from "../schedule";
import { money } from "../ui";
import { tagKeys } from "../catalogModel";
import { AFTER_PUBLISH, Dialog, nameOf, type Section } from "./CatalogEditor";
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
      <div className="bulk-bar" role="region" aria-label="Bulk actions">
        <strong>{items.length} selected</strong>
        <span className="bulk-actions">
          {can("price.edit") && (
            <button type="button" onClick={() => setOpen("price")}>
              Change price
            </button>
          )}
          {can("menu.edit") && (
            <button type="button" onClick={() => setOpen("sections")}>
              Menu sections
            </button>
          )}
          {can("catalog.edit") && (
            <button type="button" onClick={() => setOpen("tags")}>
              Tags
            </button>
          )}
          {can("catalog.edit") && (
            <button type="button" onClick={() => setOpen("schedule")}>
              Availability schedule
            </button>
          )}
          {can("catalog.edit") && (
            <button type="button" className="ghost danger" onClick={() => setOpen("archive")}>
              Archive
            </button>
          )}
        </span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={onClear}>
          Clear selection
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
        setProgress(`Saving ${n + 1} of ${items.length}…`);
        const call = fn(p);
        if (call) await call;
        n++;
      }
      return n;
    } catch (e) {
      setError(`${n ? `${n} saved, then ` : ""}"${nameOf(items[n]!.name)}" was refused: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  return { each, busy, error, setError, progress };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type PriceLine = { productId: string; name: { en: string; ar: string }; before: number | null; after: number | null; sizes: { before: number; after: number }[] };

function BulkPrice({ brandId, items, onClose, onDone }: Props) {
  const { change, ui } = usePriceChange();
  const [preview, setPreview] = useState<PriceLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const call = async (dryRun: boolean) => {
    if (!change) return setError("Type an amount first.");
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ changes: PriceLine[]; unchanged: number }>("POST", `/brands/${brandId}/bulk/prices`, { productIds: items.map((p) => p.id), change, dryRun });
      if (dryRun) setPreview(r.changes);
      else await onDone(`Changed ${plural(r.changes.length, "master price")}. Price changes need approval, then reach guests after each branch publishes.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Change price · ${plural(items.length, "item")}`} onClose={onClose} onSubmit={() => void call(!preview)} busy={busy} error={error} submitLabel={preview ? `Apply to ${plural(preview.length, "item")}` : "Preview"}>
      <div onChange={() => setPreview(null)}>{ui}</div>
      <small className="muted">Sizes move with the item's price. Choice and extra prices stay as they are. Branch overrides are not touched.</small>
      {preview && (
        <div className="preview-list">
          {preview.length === 0 ? (
            <p className="muted">No price would change.</p>
          ) : (
            <table className="table ledger">
              <tbody>
                {preview.map((x) => (
                  <tr key={x.productId}>
                    <td>{nameOf(x.name)}</td>
                    <td className="num muted">{money(x.before)}</td>
                    <td className="num">→ {money(x.after)}</td>
                    <td className="muted small">{x.sizes.length ? `${plural(x.sizes.length, "size")} too` : ""}</td>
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
    if (n !== null) await onDone(`${mode === "add" ? "Added" : "Removed"} ${plural(n, "item")} ${mode === "add" ? "to" : "from"} ${section ? nameOf(section.name) : "the section"}. ${AFTER_PUBLISH}`);
  };
  return (
    <Dialog title={`Menu sections · ${plural(items.length, "item")}`} onClose={onClose} onSubmit={submit} busy={busy || !touched.length} error={error} submitLabel={progress ?? (mode === "add" ? `Add ${plural(touched.length, "item")}` : `Remove ${plural(touched.length, "item")}`)}>
      <div className="segmented" role="group" aria-label="Add or remove">
        <button type="button" className={mode === "add" ? "on" : ""} aria-pressed={mode === "add"} onClick={() => setMode("add")}>
          Add to section
        </button>
        <button type="button" className={mode === "remove" ? "on" : ""} aria-pressed={mode === "remove"} onClick={() => setMode("remove")}>
          Remove from section
        </button>
      </div>
      <label>
        Section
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
          ? `${plural(items.length - touched.length, "item")} already ${items.length - touched.length === 1 ? "is" : "are"} there. Items keep their other sections.`
          : "Items stay in the catalog and in their other sections. An item left in no section is hidden from guests."}
      </small>
    </Dialog>
  );
}

function BulkTags({ items, onClose, onDone }: Props) {
  const all = [...BADGES.map((b) => ({ key: b, label: BADGE_LABELS[b].en, kind: "badges" as const })), ...DIETARY.map((d) => ({ key: d, label: DIETARY_LABELS[d].en, kind: "dietary" as const }))];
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
    if (n !== null) await onDone(`Updated tags on ${plural(n, "item")}. ${AFTER_PUBLISH}`);
  };
  return (
    <Dialog title={`Tags · ${plural(items.length, "item")}`} onClose={onClose} onSubmit={submit} busy={busy || !touched.length} error={error} submitLabel={progress ?? `Update ${plural(touched.length, "item")}`}>
      <table className="table ledger">
        <tbody>
          {all.map((t) => {
            const have = items.filter((p) => tagKeys(p).includes(t.key)).length;
            return (
              <tr key={t.key}>
                <td>
                  {t.label} <small className="muted">· on {have} of {items.length}</small>
                </td>
                <td className="actions">
                  <div className="segmented" role="group" aria-label={t.label}>
                    {(["", "add", "remove"] as const).map((v) => (
                      <button key={v} type="button" className={(plan[t.key] ?? "") === v ? "on" : ""} aria-pressed={(plan[t.key] ?? "") === v} onClick={() => setPlan((x) => ({ ...x, [t.key]: v }))}>
                        {v === "" ? "Leave" : v === "add" ? "Add" : "Remove"}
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
    if (n !== null) await onDone(`${next ? "Set the availability schedule on" : "Made always available:"} ${plural(n, "item")}. ${AFTER_PUBLISH}`);
  };
  return (
    <Dialog title={`Availability schedule · ${plural(items.length, "item")}`} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={progress ?? `Apply to ${plural(items.length, "item")}`}>
      <p className="muted">Replaces each item's schedule. Outside these hours guests don't see the item, in every branch's local time.</p>
      <label className="check">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        Always available (clear the schedule)
      </label>
      {!always && <ScheduleEditor value={schedule} onChange={setSchedule} />}
    </Dialog>
  );
}

function BulkArchive({ items, onClose, onDone }: Props) {
  const { each, busy, error, progress } = useEach();
  const submit = async () => {
    const n = await each(items, (p) => api("POST", `/products/${p.id}/archive`));
    if (n !== null) await onDone(`Archived ${plural(n, "item")}. They leave every branch menu on the next publish; restore them from Archived.`);
  };
  return (
    <Dialog title={`Archive ${plural(items.length, "item")}?`} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={progress ?? `Archive ${plural(items.length, "item")}`} danger>
      <p>They leave every branch's menu on the next publish. Their history is kept, and you can restore them from Archived at the bottom of the catalog.</p>
      <ul className="compact-list">
        {items.slice(0, 8).map((p) => (
          <li key={p.id}>{nameOf(p.name)}</li>
        ))}
        {items.length > 8 && <li className="muted">and {items.length - 8} more</li>}
      </ul>
    </Dialog>
  );
}
