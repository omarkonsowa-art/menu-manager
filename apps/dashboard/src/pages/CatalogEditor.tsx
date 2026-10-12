import { useState, type FormEvent, type ReactNode } from "react";
import { api, type EditorCatalog, type EditorProduct } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Bilingual, Notice, parsePounds, useAction } from "../ui";
import { nm, t, tn } from "../i18n";

/**
 * Pieces of the Master Catalog editor (PRD sections 3 and 4): adding items and sections, choosing
 * an item's menu sections, and archived items with restore. The Catalog page places these;
 * everything here only changes the draft, which branches show on their next publish.
 */

export type Section = EditorCatalog["categories"][number];
/** Called after a change with a message for the page, which then reloads the catalog. */
export type Changed = (message: string) => void | Promise<void>;

/** The name to show, in the dashboard's language (the other one when it is missing). */
export const nameOf = (n: { en: string; ar: string }) => nm({ nameEn: n.en, nameAr: n.ar });

/** The catalog without archived dishes and sections, as branches will publish it. */
export function liveCatalog(data: EditorCatalog) {
  const products = data.products.filter((p) => !p.archivedAt);
  const ids = new Set(products.map((p) => p.id));
  const categories = data.categories.filter((c) => !c.archivedAt).map((c) => ({ ...c, productIds: c.productIds.filter((id) => ids.has(id)) }));
  return { products, categories };
}

export function Dialog({ title, onClose, onSubmit, children, busy, error, submitLabel, danger }: { title: string; onClose: () => void; onSubmit: () => void; children: ReactNode; busy: boolean; error: string | null; submitLabel: string; danger?: boolean }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={title}>
        <h2>{title}</h2>
        {children}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className={danger ? "danger-solid" : "primary"} disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

export function SectionChecks({ sections, value, onChange }: { sections: Section[]; value: string[]; onChange: (ids: string[]) => void }) {
  if (!sections.length) return <p className="muted">{t("There are no sections yet. Add one first.")}</p>;
  return (
    <div className="check-list">
      {sections.map((s) => (
        <label key={s.id} className="check">
          <input type="checkbox" checked={value.includes(s.id)} onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))} />
          <Bilingual en={s.name.en} ar={s.name.ar} />
        </label>
      ))}
    </div>
  );
}

/** SKU and POS reference fields, shared by the add item form and the item drawer. */
export function InternalRefsFields({ sku, posRef, onChange, disabled }: { sku: string; posRef: string; onChange: (k: "sku" | "posRef", v: string) => void; disabled?: boolean }) {
  return (
    <div className="grid-2">
      <label>
        {t("SKU")} <small className="muted">{t("(internal, optional)")}</small>
        <input value={sku} maxLength={64} onChange={(e) => onChange("sku", e.target.value)} disabled={disabled} />
      </label>
      <label>
        {t("POS reference")} <small className="muted">{t("(internal, optional)")}</small>
        <input value={posRef} maxLength={64} onChange={(e) => onChange("posRef", e.target.value)} disabled={disabled} />
      </label>
    </div>
  );
}

/** Add an item to the master catalog, optionally in sections and switched on in every branch. */
export function AddItem({ brandId, sections, onClose, onSaved }: { brandId: string; sections: Section[]; onClose: () => void; onSaved: Changed }) {
  const { can } = useSession();
  const { branches } = useOrg();
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const [form, setForm] = useState({ nameEn: "", nameAr: "", descriptionEn: "", descriptionAr: "", price: "", sku: "", posRef: "" });
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [everyBranch, setEveryBranch] = useState(can("branch.assign"));
  const { busy, error, setError, run } = useAction();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async () => {
    const price = can("price.edit") ? parsePounds(form.price) : null;
    if (price === undefined) return setError(t("Type the price as a number, for example 270 or 270.50."));
    if (!form.nameEn.trim() && !form.nameAr.trim()) return setError(t("Give the item a name in English or Arabic."));
    const created = await run(async () => {
      const dish = await api<{ id: string }>("POST", `/brands/${brandId}/products`, {
        nameEn: form.nameEn,
        nameAr: form.nameAr,
        descriptionEn: form.descriptionEn,
        descriptionAr: form.descriptionAr,
        price,
        sku: form.sku || null,
        posRef: form.posRef || null,
        ...(can("menu.edit") ? { categoryIds } : {}),
      });
      if (everyBranch) for (const b of brandBranches) await api("PUT", `/branches/${b.id}/products/${dish.id}`, { active: true });
      return dish;
    });
    if (created) {
      const name = nameOf({ en: form.nameEn, ar: form.nameAr });
      await onSaved(
        everyBranch
          ? tn(brandBranches.length, "Added \"{name}\". It is switched on in the branch. Guests see it after each branch publishes.", "Added \"{name}\". It is switched on in all {n} branches. Guests see it after each branch publishes.", { name })
          : t("Added \"{name}\". Switch it on in each branch's Items & Availability. Guests see it after each branch publishes.", { name }),
      );
    }
  };

  return (
    <Dialog title={t("Add item")} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={busy ? t("Saving…") : t("Add to draft")}>
      <div className="grid-2">
        <label>
          {t("Name (English)")}
          <input value={form.nameEn} onChange={set("nameEn")} autoFocus />
        </label>
        <label>
          الاسم (عربي)
          <input dir="rtl" lang="ar" value={form.nameAr} onChange={set("nameAr")} />
        </label>
        <label>
          {t("Description (English)")}
          <textarea rows={3} value={form.descriptionEn} onChange={set("descriptionEn")} />
        </label>
        <label>
          الوصف (عربي)
          <textarea dir="rtl" lang="ar" rows={3} value={form.descriptionAr} onChange={set("descriptionAr")} />
        </label>
      </div>
      {can("price.edit") && (
        <label className="narrow">
          {t("Master price (EGP)")}
          <input inputMode="decimal" value={form.price} onChange={set("price")} placeholder={t("No price")} />
        </label>
      )}
      <InternalRefsFields sku={form.sku} posRef={form.posRef} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} />
      {can("menu.edit") && (
        <div>
          <p className="label">{t("Menu sections")}</p>
          <SectionChecks sections={sections} value={categoryIds} onChange={setCategoryIds} />
        </div>
      )}
      {can("branch.assign") && brandBranches.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={everyBranch} onChange={(e) => setEveryBranch(e.target.checked)} />
          {t("Switch it on in every branch of this brand")}
        </label>
      )}
    </Dialog>
  );
}

/** New section, or rename one. */
export function SectionForm({ brandId, section, onClose, onSaved }: { brandId: string; section?: Section; onClose: () => void; onSaved: Changed }) {
  const [form, setForm] = useState({ nameEn: section?.name.en ?? "", nameAr: section?.name.ar ?? "" });
  const { busy, error, setError, run } = useAction();
  const submit = async () => {
    if (!form.nameEn.trim() && !form.nameAr.trim()) return setError(t("Give the section a name in English or Arabic."));
    const ok = await run(() => (section ? api("PATCH", `/categories/${section.id}`, form) : api("POST", `/brands/${brandId}/categories`, form)));
    const name = nameOf({ en: form.nameEn, ar: form.nameAr });
    if (ok) await onSaved(section ? t("Renamed the section to \"{name}\". Guests see it after each branch publishes.", { name }) : t("Added the section \"{name}\". Add items to it from each item's Menu sections.", { name }));
  };
  return (
    <Dialog title={section ? t("Rename section") : t("Add section")} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={busy ? t("Saving…") : t("Save to draft")}>
      <div className="grid-2">
        <label>
          {t("Name (English)")}
          <input value={form.nameEn} onChange={(e) => setForm((f) => ({ ...f, nameEn: e.target.value }))} autoFocus />
        </label>
        <label>
          الاسم (عربي)
          <input dir="rtl" lang="ar" value={form.nameAr} onChange={(e) => setForm((f) => ({ ...f, nameAr: e.target.value }))} />
        </label>
      </div>
    </Dialog>
  );
}

/** Choose every menu section an item appears in. */
export function SectionsDialog({ product, sections, current, onClose, onSaved }: { product: EditorProduct; sections: Section[]; current: string[]; onClose: () => void; onSaved: Changed }) {
  const [value, setValue] = useState(current);
  const { busy, error, run } = useAction();
  const name = nameOf(product.name);
  const submit = async () => {
    if (await run(() => api("PUT", `/products/${product.id}/sections`, { categoryIds: value }))) {
      await onSaved(value.length ? tn(value.length, "\"{name}\" now appears in 1 section. Guests see it after each branch publishes.", "\"{name}\" now appears in {n} sections. Guests see it after each branch publishes.", { name }) : t("\"{name}\" is in no section now, so guests won't see it.", { name }));
    }
  };
  return (
    <Dialog title={t("Menu sections for {name}", { name })} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={busy ? t("Saving…") : t("Save to draft")}>
      <p className="muted">{t("One item can appear in several sections. Its name, description and price stay the same everywhere.")}</p>
      <SectionChecks sections={sections} value={value} onChange={setValue} />
    </Dialog>
  );
}

/** Archived items and sections, with Restore. Archived things keep their history. */
export function Archived({ data, onChanged }: { data: EditorCatalog; onChanged: Changed }) {
  const { can } = useSession();
  const { busy, error, run } = useAction();
  const archivedDishes = data.products.filter((p) => p.archivedAt);
  const archivedSections = data.categories.filter((c) => c.archivedAt);
  const restore = async (kind: "products" | "categories", id: string, name: string) => {
    if (await run(() => api("POST", `/${kind}/${id}/restore`))) await onChanged(t("Restored \"{name}\". Guests see it after each branch publishes.", { name }));
  };
  if (!archivedDishes.length && !archivedSections.length) return <p className="muted">{t("Nothing is archived.")}</p>;
  return (
    <>
      <Notice kind="error">{error}</Notice>
      <table className="table ledger">
        <tbody>
          {[...archivedSections.map((c) => ({ kind: "categories" as const, id: c.id, name: c.name, what: "Section" })), ...archivedDishes.map((p) => ({ kind: "products" as const, id: p.id, name: p.name, what: "Item" }))].map((x) => (
            <tr key={x.id}>
              <td>
                <span className="item-name">{x.name.en || x.name.ar}</span>
                {x.name.ar && x.name.en && (
                  <span className="item-ar" dir="rtl" lang="ar">
                    {x.name.ar}
                  </span>
                )}
              </td>
              <td className="muted">{t(x.what)}</td>
              <td className="actions">
                {can("catalog.edit") && (
                  <button className="ghost" disabled={busy} onClick={() => restore(x.kind, x.id, nameOf(x.name))}>
                    {t("Restore")}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
