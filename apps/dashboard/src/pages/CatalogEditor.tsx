import { useState, type FormEvent, type ReactNode } from "react";
import { api, type EditorCatalog, type EditorProduct } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Bilingual, Notice, money, parsePounds, useAction } from "../ui";

/**
 * Editing the master catalog by hand (PRD sections 3 and 4): new dishes and sections, where each
 * dish appears and in what order, and archiving with restore. The Catalog page places these pieces;
 * everything here only changes the draft, which branches show on their next publish.
 */

type Section = EditorCatalog["categories"][number];
/** Called after a change with a message for the page, which then reloads the catalog. */
type Changed = (message: string) => void | Promise<void>;

const nameOf = (n: { en: string; ar: string }) => n.en || n.ar;
const AFTER_PUBLISH = "Guests see it after each branch publishes.";

/** The catalog without archived dishes and sections, as branches will publish it. */
export function liveCatalog(data: EditorCatalog) {
  const products = data.products.filter((p) => !p.archivedAt);
  const ids = new Set(products.map((p) => p.id));
  const categories = data.categories.filter((c) => !c.archivedAt).map((c) => ({ ...c, productIds: c.productIds.filter((id) => ids.has(id)) }));
  return { products, categories };
}

function Dialog({ title, onClose, onSubmit, children, busy, error, submitLabel }: { title: string; onClose: () => void; onSubmit: () => void; children: ReactNode; busy: boolean; error: string | null; submitLabel: string }) {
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
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

function SectionChecks({ sections, value, onChange }: { sections: Section[]; value: string[]; onChange: (ids: string[]) => void }) {
  if (!sections.length) return <p className="muted">There are no sections yet. Add one first.</p>;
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

/** SKU and POS reference fields, shared by the new dish and edit dish forms. */
export function InternalRefsFields({ sku, posRef, onChange, disabled }: { sku: string; posRef: string; onChange: (k: "sku" | "posRef", v: string) => void; disabled?: boolean }) {
  return (
    <div className="grid-2">
      <label>
        SKU <small className="muted">(internal, optional)</small>
        <input value={sku} maxLength={64} onChange={(e) => onChange("sku", e.target.value)} disabled={disabled} />
      </label>
      <label>
        POS reference <small className="muted">(internal, optional)</small>
        <input value={posRef} maxLength={64} onChange={(e) => onChange("posRef", e.target.value)} disabled={disabled} />
      </label>
    </div>
  );
}

/** Buttons at the top of the catalog: new dish, new section, arrange sections. */
export function CatalogToolbar({ brandId, data, onChanged }: { brandId: string; data: EditorCatalog; onChanged: Changed }) {
  const { can } = useSession();
  const [open, setOpen] = useState<"dish" | "section" | "arrange" | null>(null);
  const live = liveCatalog(data);
  const done = async (msg: string) => {
    setOpen(null);
    await onChanged(msg);
  };
  return (
    <div className="row-end">
      {can("menu.edit") && live.categories.length > 1 && (
        <button className="ghost" onClick={() => setOpen("arrange")}>
          Arrange sections
        </button>
      )}
      {can("catalog.edit") && (
        <button className="ghost" onClick={() => setOpen("section")}>
          New section
        </button>
      )}
      {can("catalog.edit") && (
        <button className="primary" onClick={() => setOpen("dish")}>
          New dish
        </button>
      )}
      {open === "dish" && <NewDish brandId={brandId} sections={live.categories} onClose={() => setOpen(null)} onSaved={done} />}
      {open === "section" && <SectionForm brandId={brandId} onClose={() => setOpen(null)} onSaved={done} />}
      {open === "arrange" && <ArrangeSections brandId={brandId} sections={live.categories} onClose={() => setOpen(null)} onSaved={done} />}
    </div>
  );
}

function NewDish({ brandId, sections, onClose, onSaved }: { brandId: string; sections: Section[]; onClose: () => void; onSaved: Changed }) {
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
    if (price === undefined) return setError("Type the price as a number, for example 270 or 270.50.");
    if (!form.nameEn.trim() && !form.nameAr.trim()) return setError("Give the dish a name in English or Arabic.");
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
      const where = everyBranch ? `It is switched on in ${brandBranches.length === 1 ? "the branch" : `all ${brandBranches.length} branches`}.` : "Switch it on in each branch's menu.";
      await onSaved(`Added "${form.nameEn || form.nameAr}". ${where} ${AFTER_PUBLISH}`);
    }
  };

  return (
    <Dialog title="New dish" onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel="Add to draft">
      <div className="grid-2">
        <label>
          Name (English)
          <input value={form.nameEn} onChange={set("nameEn")} autoFocus />
        </label>
        <label>
          الاسم (عربي)
          <input dir="rtl" lang="ar" value={form.nameAr} onChange={set("nameAr")} />
        </label>
        <label>
          Description (English)
          <textarea rows={3} value={form.descriptionEn} onChange={set("descriptionEn")} />
        </label>
        <label>
          الوصف (عربي)
          <textarea dir="rtl" lang="ar" rows={3} value={form.descriptionAr} onChange={set("descriptionAr")} />
        </label>
      </div>
      {can("price.edit") && (
        <label className="narrow">
          Master price (EGP)
          <input inputMode="decimal" value={form.price} onChange={set("price")} placeholder="No price" />
        </label>
      )}
      <InternalRefsFields sku={form.sku} posRef={form.posRef} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} />
      {can("menu.edit") && (
        <div>
          <p className="label">Sections</p>
          <SectionChecks sections={sections} value={categoryIds} onChange={setCategoryIds} />
        </div>
      )}
      {can("branch.assign") && brandBranches.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={everyBranch} onChange={(e) => setEveryBranch(e.target.checked)} />
          Switch it on in every branch of this brand
        </label>
      )}
    </Dialog>
  );
}

/** New section, or rename one. */
function SectionForm({ brandId, section, onClose, onSaved }: { brandId: string; section?: Section; onClose: () => void; onSaved: Changed }) {
  const [form, setForm] = useState({ nameEn: section?.name.en ?? "", nameAr: section?.name.ar ?? "" });
  const { busy, error, setError, run } = useAction();
  const submit = async () => {
    if (!form.nameEn.trim() && !form.nameAr.trim()) return setError("Give the section a name in English or Arabic.");
    const ok = await run(() => (section ? api("PATCH", `/categories/${section.id}`, form) : api("POST", `/brands/${brandId}/categories`, form)));
    if (ok) await onSaved(section ? `Renamed the section to "${form.nameEn || form.nameAr}". ${AFTER_PUBLISH}` : `Added the section "${form.nameEn || form.nameAr}". Put dishes in it from each dish's Sections button.`);
  };
  return (
    <Dialog title={section ? "Rename section" : "New section"} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel="Save to draft">
      <div className="grid-2">
        <label>
          Name (English)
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

const move = <T,>(list: T[], i: number, by: number) => {
  const out = [...list];
  const [x] = out.splice(i, 1);
  out.splice(i + by, 0, x!);
  return out;
};

function UpDown({ index, count, label, onMove, disabled }: { index: number; count: number; label: string; onMove: (by: number) => void; disabled?: boolean }) {
  return (
    <>
      <button type="button" className="ghost" aria-label={`Move ${label} up`} title="Move up" disabled={disabled || index === 0} onClick={() => onMove(-1)}>
        ↑
      </button>
      <button type="button" className="ghost" aria-label={`Move ${label} down`} title="Move down" disabled={disabled || index === count - 1} onClick={() => onMove(1)}>
        ↓
      </button>
    </>
  );
}

function ArrangeSections({ brandId, sections, onClose, onSaved }: { brandId: string; sections: Section[]; onClose: () => void; onSaved: Changed }) {
  const [order, setOrder] = useState(sections);
  const { busy, error, run } = useAction();
  const submit = async () => {
    if (await run(() => api("PUT", `/brands/${brandId}/categories/order`, { categoryIds: order.map((s) => s.id) }))) await onSaved(`Saved the section order. ${AFTER_PUBLISH}`);
  };
  return (
    <Dialog title="Arrange sections" onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel="Save order">
      <ol className="arrange-list">
        {order.map((s, i) => (
          <li key={s.id}>
            <Bilingual en={s.name.en} ar={s.name.ar} />
            <span className="dish-controls">
              <UpDown index={i} count={order.length} label={nameOf(s.name)} onMove={(by) => setOrder(move(order, i, by))} />
            </span>
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

/** Rename and archive buttons beside a section's heading. */
export function SectionActions({ brandId, section, onChanged }: { brandId: string; section: Section; onChanged: Changed }) {
  const { can } = useSession();
  const [renaming, setRenaming] = useState(false);
  const { busy, error, run } = useAction();
  if (!can("catalog.edit")) return null;
  const archive = async () => {
    if (await run(() => api("POST", `/categories/${section.id}/archive`))) await onChanged(`Archived the section "${nameOf(section.name)}". It leaves branch menus on their next publish; its dishes stay in the catalog. Restore it from Archived below.`);
  };
  return (
    <span className="dish-controls">
      <button className="ghost" onClick={() => setRenaming(true)}>
        Rename
      </button>
      <button className="ghost" onClick={archive} disabled={busy}>
        Archive section
      </button>
      {error && <small className="error-text">{error}</small>}
      {renaming && (
        <SectionForm
          brandId={brandId}
          section={section}
          onClose={() => setRenaming(false)}
          onSaved={async (m) => {
            setRenaming(false);
            await onChanged(m);
          }}
        />
      )}
    </span>
  );
}

/**
 * Buttons on a dish's row inside a section: move up or down, choose its sections, take it out of
 * this section, archive it. Without a section (dishes in no section yet) only the last two kinds show.
 */
export function DishActions({ data, product, section, onChanged }: { data: EditorCatalog; product: EditorProduct; section?: Section; onChanged: Changed }) {
  const { can } = useSession();
  const [placing, setPlacing] = useState(false);
  const { busy, error, run } = useAction();
  const live = liveCatalog(data);
  const ids = section ? live.categories.find((c) => c.id === section.id)?.productIds ?? [] : [];
  const index = ids.indexOf(product.id);
  const name = nameOf(product.name);

  const reorder = async (by: number) => {
    if (await run(() => api("PUT", `/categories/${section!.id}/products`, { productIds: move(ids, index, by) }))) await onChanged(`Moved "${name}" ${by < 0 ? "up" : "down"} in ${nameOf(section!.name)}. ${AFTER_PUBLISH}`);
  };
  const remove = async () => {
    if (await run(() => api("DELETE", `/categories/${section!.id}/products/${product.id}`))) await onChanged(`Took "${name}" out of ${nameOf(section!.name)}. It stays in the catalog. ${AFTER_PUBLISH}`);
  };
  const archive = async () => {
    if (await run(() => api("POST", `/products/${product.id}/archive`))) await onChanged(`Archived "${name}". It leaves every branch menu on the next publish. Restore it from Archived below.`);
  };

  return (
    <>
      {can("menu.edit") && section && <UpDown index={index} count={ids.length} label={name} onMove={reorder} disabled={busy} />}
      {can("menu.edit") && (
        <button className="ghost" onClick={() => setPlacing(true)}>
          Sections
        </button>
      )}
      {can("menu.edit") && section && (
        <button className="ghost" onClick={remove} disabled={busy} aria-label={`Take ${name} out of ${nameOf(section.name)}`}>
          Remove
        </button>
      )}
      {can("catalog.edit") && (
        <button className="ghost" onClick={archive} disabled={busy} aria-label={`Archive ${name}`}>
          Archive
        </button>
      )}
      {error && <small className="error-text block">{error}</small>}
      {placing && (
        <PlaceDish
          product={product}
          sections={live.categories}
          current={live.categories.filter((c) => c.productIds.includes(product.id)).map((c) => c.id)}
          onClose={() => setPlacing(false)}
          onSaved={async (m) => {
            setPlacing(false);
            await onChanged(m);
          }}
        />
      )}
    </>
  );
}

function PlaceDish({ product, sections, current, onClose, onSaved }: { product: EditorProduct; sections: Section[]; current: string[]; onClose: () => void; onSaved: Changed }) {
  const [value, setValue] = useState(current);
  const { busy, error, run } = useAction();
  const name = nameOf(product.name);
  const submit = async () => {
    if (await run(() => api("PUT", `/products/${product.id}/sections`, { categoryIds: value }))) {
      await onSaved(value.length ? `"${name}" now appears in ${value.length === 1 ? "1 section" : `${value.length} sections`}. ${AFTER_PUBLISH}` : `"${name}" is in no section now, so guests won't see it.`);
    }
  };
  return (
    <Dialog title={`Sections for ${name}`} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel="Save to draft">
      <p className="muted">The same dish can appear in several sections. Its name, description and price stay the same everywhere.</p>
      <SectionChecks sections={sections} value={value} onChange={setValue} />
    </Dialog>
  );
}

/** Live dishes that sit in no section (guests can't find them), and archived dishes and sections with Restore. */
export function OtherDishes({ data, onChanged }: { data: EditorCatalog; onChanged: Changed }) {
  const { can } = useSession();
  const { busy, error, run } = useAction();
  const live = liveCatalog(data);
  const placed = new Set(live.categories.flatMap((c) => c.productIds));
  const unplaced = live.products.filter((p) => !placed.has(p.id));
  const archivedDishes = data.products.filter((p) => p.archivedAt);
  const archivedSections = data.categories.filter((c) => c.archivedAt);
  const restore = async (kind: "products" | "categories", id: string, name: string) => {
    if (await run(() => api("POST", `/${kind}/${id}/restore`))) await onChanged(`Restored "${name}". ${AFTER_PUBLISH}`);
  };

  return (
    <>
      {unplaced.length > 0 && (
        <section className="card" aria-label="Dishes in no section">
          <h2>Not in any section</h2>
          <p className="muted">Guests can't see these until they are put in a section.</p>
          <table className="table catalog-table">
            <tbody>
              {unplaced.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Bilingual en={p.name.en} ar={p.name.ar} />
                  </td>
                  <td className="num">{money(p.price)}</td>
                  <td className="actions dish-actions">
                    <DishActions data={data} product={p} onChanged={onChanged} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {(archivedDishes.length > 0 || archivedSections.length > 0) && (
        <section className="card" aria-label="Archived">
          <h2>Archived</h2>
          <p className="muted">Archived dishes and sections keep their history. They leave branch menus on the next publish, and Restore brings them back where they were.</p>
          <Notice kind="error">{error}</Notice>
          <table className="table">
            <tbody>
              {archivedSections.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Bilingual en={c.name.en} ar={c.name.ar} />
                    <small className="muted block">Section</small>
                  </td>
                  <td className="actions">
                    {can("catalog.edit") && (
                      <button className="ghost" disabled={busy} onClick={() => restore("categories", c.id, nameOf(c.name))}>
                        Restore
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {archivedDishes.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Bilingual en={p.name.en} ar={p.name.ar} />
                    <small className="muted block">Dish</small>
                  </td>
                  <td className="actions">
                    {can("catalog.edit") && (
                      <button className="ghost" disabled={busy} onClick={() => restore("products", p.id, nameOf(p.name))}>
                        Restore
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
