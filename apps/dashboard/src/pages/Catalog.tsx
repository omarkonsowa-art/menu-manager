import { useMemo, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { api, get, type EditorCatalog, type EditorProduct, type Product } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { DishTags } from "./DishTags";
import { DishPhoto } from "./DishPhoto";
import { Bilingual, Loading, Notice, money, parsePounds, toPounds, useAction, useLoad } from "../ui";
import { DishOptions } from "./DishOptions";
import { CatalogToolbar, DishActions, InternalRefsFields, OtherDishes, SectionActions, liveCatalog } from "./CatalogEditor";
import { DishHoursButton, DishHoursNote } from "./DishHours";

/** Brand master catalog: one row per product, shared by every branch. */
export function Catalog() {
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const { data: all, error, reload } = useLoad(() => get<EditorCatalog>(`/brands/${brandId}/catalog/editor`), [brandId]);
  // Archived dishes and sections are listed apart (see CatalogEditor.tsx); everything else works on the live catalog.
  const data = useMemo(() => all && liveCatalog(all), [all]);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [editing, setEditing] = useState<EditorProduct | null>(null);
  const [optionsOf, setOptionsOf] = useState<Product | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // Reload first, so the message never shows next to the catalog as it was before the change.
  const changed = async (msg: string) => {
    await reload();
    setSaved(msg);
  };

  const placements = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of data?.categories ?? []) for (const id of c.productIds) m.set(id, [...(m.get(id) ?? []), c.name.en]);
    return m;
  }, [data]);

  const sections = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const byId = new Map(data.products.map((p) => [p.id, p]));
    const match = (p: Product) => !q || `${p.name.en} ${p.name.ar} ${p.description.en} ${p.description.ar}`.toLowerCase().includes(q);
    return data.categories
      .filter((c) => !categoryId || c.id === categoryId)
      .map((c) => ({ ...c, products: c.productIds.map((id) => byId.get(id)!).filter((p) => p && match(p)) }))
      .filter((c) => c.products.length);
  }, [data, query, categoryId]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data || !all) return <Loading what="the catalog" />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Catalog and master prices</h1>
          <p className="muted">
            {brand?.nameEn}: {data.products.length} dishes in {data.categories.length} categories. Every branch uses these names and prices unless it sets its own price.
          </p>
        </div>
        <CatalogToolbar brandId={brandId!} data={all} onChanged={changed} />
      </div>
      <Notice kind="success">{saved}</Notice>
      <div className="toolbar">
        <input type="search" placeholder="Search dishes in English or Arabic" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search dishes" />
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {data.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name.en}
            </option>
          ))}
        </select>
      </div>
      {sections.length === 0 && <p className="muted">No dishes match.</p>}
      {sections.map((c) => (
        <section key={c.id} className="card">
          <div className="section-head">
            <h2>
              <Bilingual en={c.name.en} ar={c.name.ar} />
            </h2>
            <SectionActions brandId={brandId!} section={c} onChanged={changed} />
          </div>
          <table className="table catalog-table">
            <thead>
              <tr>
                <th>Dish</th>
                <th className="num">Master price</th>
                <th>Options</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {c.products.map((p) => {
                const others = (placements.get(p.id) ?? []).filter((n) => n !== c.name.en);
                return (
                  <tr key={p.id}>
                    <td>
                      <Bilingual en={p.name.en} ar={p.name.ar} />
                      {others.length > 0 && <small className="muted block">Also in {others.join(", ")}</small>}
                      <DishTags product={p} onSaved={async (msg) => { setSaved(msg); await reload(); }} />
                      <DishHoursNote product={p} />
                    </td>
                    <td className="num">{priceLabel(p)}</td>
                    <td>
                      <small className="muted">{p.optionGroups.map((g) => `${g.name.en}: ${g.options.length}`).join(" · ") || "—"}</small>
                    </td>
                    <td className="actions dish-actions">
                      <DishHoursButton product={p} onSaved={(msg) => { setSaved(msg); void reload(); }} />
                      {(can("catalog.edit") || can("price.edit")) && (
                        <button className="ghost" onClick={() => setEditing(p)}>
                          Edit
                        </button>
                      )}
                      {(can("catalog.edit") || can("price.edit")) && (
                        <button className="ghost" onClick={() => setOptionsOf(p)}>
                          Sizes and extras
                        </button>
                      )}
                      <DishActions data={all} product={p} section={c} onChanged={changed} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
      {optionsOf && (
        <DishOptions
          product={optionsOf}
          onClose={() => setOptionsOf(null)}
          onSaved={async (msg) => {
            setOptionsOf(null);
            setSaved(msg);
            await reload();
          }}
        />
      )}
      <OtherDishes data={all} onChanged={changed} />
      {editing && (
        <EditProduct
          product={editing}
          onClose={() => setEditing(null)}
          onPhoto={reload}
          onSaved={async (msg) => {
            setEditing(null);
            setSaved(msg);
            await reload();
          }}
        />
      )}
    </>
  );
}

const sizes = (p: Product) => p.optionGroups.find((g) => g.kind === "size");

function priceLabel(p: Product) {
  const s = sizes(p);
  if (s?.options.length) return `from ${money(Math.min(...s.options.map((o) => o.price)))}`;
  return money(p.price);
}

function EditProduct({ product, onClose, onSaved, onPhoto }: { product: EditorProduct; onClose: () => void; onSaved: (msg: string) => void; onPhoto?: () => void }) {
  const { can } = useSession();
  const [form, setForm] = useState({
    nameEn: product.name.en,
    nameAr: product.name.ar,
    descriptionEn: product.description.en,
    descriptionAr: product.description.ar,
    price: toPounds(product.price),
    sku: product.sku ?? "",
    posRef: product.posRef ?? "",
  });
  const { busy, error, setError, run } = useAction();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const sizeGroup = sizes(product);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {};
    if (can("catalog.edit")) {
      if (form.nameEn !== product.name.en) body.nameEn = form.nameEn.trim();
      if (form.nameAr !== product.name.ar) body.nameAr = form.nameAr.trim();
      if (form.descriptionEn !== product.description.en) body.descriptionEn = form.descriptionEn.trim();
      if (form.descriptionAr !== product.description.ar) body.descriptionAr = form.descriptionAr.trim();
      if (form.sku.trim() !== (product.sku ?? "")) body.sku = form.sku.trim() || null;
      if (form.posRef.trim() !== (product.posRef ?? "")) body.posRef = form.posRef.trim() || null;
    }
    if (can("price.edit")) {
      const price = parsePounds(form.price);
      if (price === undefined) return setError("Type the price as a number, for example 270 or 270.50.");
      if (price !== product.price) body.price = price;
    }
    if (!Object.keys(body).length) return onClose();
    // What each changed field held when this dialog opened, so the server can refuse a stale save.
    const start: Record<string, unknown> = { nameEn: product.name.en, nameAr: product.name.ar, descriptionEn: product.description.en, descriptionAr: product.description.ar, sku: product.sku ?? null, posRef: product.posRef ?? null, price: product.price };
    const was = Object.fromEntries(Object.keys(body).map((k) => [k, start[k]]));
    if (await run(() => api("PATCH", `/products/${product.id}`, { ...body, was }))) {
      onSaved(
        "price" in body
          ? `Saved "${form.nameEn}". The new master price reaches guests after each branch publishes it, and price changes need approval first.`
          : `Saved "${form.nameEn}". Guests see it after each branch publishes.`,
      );
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={`Edit ${product.name.en}`}>
        <h2>Edit dish</h2>
        <div className="grid-2">
          <label>
            Name (English)
            <input value={form.nameEn} onChange={set("nameEn")} disabled={!can("catalog.edit")} required />
          </label>
          <label>
            الاسم (عربي)
            <input dir="rtl" lang="ar" value={form.nameAr} onChange={set("nameAr")} disabled={!can("catalog.edit")} />
          </label>
          <label>
            Description (English)
            <textarea rows={3} value={form.descriptionEn} onChange={set("descriptionEn")} disabled={!can("catalog.edit")} />
          </label>
          <label>
            الوصف (عربي)
            <textarea dir="rtl" lang="ar" rows={3} value={form.descriptionAr} onChange={set("descriptionAr")} disabled={!can("catalog.edit")} />
          </label>
        </div>
        {can("catalog.edit") && <DishPhoto productId={product.id} name={form.nameEn || product.name.en} photo={product.photo ?? null} onChanged={onPhoto} />}
        <InternalRefsFields sku={form.sku} posRef={form.posRef} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} disabled={!can("catalog.edit")} />
        {sizeGroup ? (
          <div>
            <p className="label">Size prices</p>
            <p className="muted">
              {sizeGroup.options.map((o) => `${o.name.en}: ${money(o.price)}`).join(" · ")}
            </p>
            <small className="muted">Sizes carry the full price. Change them under Sizes and extras.</small>
          </div>
        ) : (
          <label className="narrow">
            Master price (EGP)
            <input inputMode="decimal" value={form.price} onChange={set("price")} disabled={!can("price.edit")} placeholder="No price" />
          </label>
        )}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : "Save to draft"}
          </button>
        </div>
      </form>
    </div>
  );
}
