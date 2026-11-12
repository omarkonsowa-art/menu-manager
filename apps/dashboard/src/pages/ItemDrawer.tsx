import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { BADGES, BADGE_LABELS, DIETARY, DIETARY_LABELS, cheapestPrice, type Badge, type Dietary } from "@menu/core";
import { api, type EditorProduct } from "../api";
import { useSession } from "../session";
import { scheduleText } from "../schedule";
import { Glyph } from "../Shell";
import { Notice, money, parsePounds, toPounds, useAction } from "../ui";
import { sizeGroup } from "../catalogModel";
import { InternalRefsFields, nameOf, type Section } from "./CatalogEditor";
import { DishPhoto } from "./DishPhoto";
import { DishOptions } from "./DishOptions";
import { DishHoursDialog } from "./DishHours";
import { ItemHistory, type Restorable } from "./ItemHistory";
import { useConfirm } from "../Confirm";
import { lang, mainName, OtherName, t, tn } from "../i18n";
import { useSectionFind } from "../SectionFind";

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * The master item editor, a panel on the right so the catalog stays where it was underneath.
 * English and Arabic sit side by side. Text, price, tags and sections save together; photo,
 * modifiers and the availability schedule save on their own, as they always have.
 */
export function ItemDrawer({ product, sections, onClose, onSaved, onChangedInPlace }: { product: EditorProduct; sections: Section[]; onClose: () => void; onSaved: (msg: string) => void | Promise<void>; onChangedInPlace: (msg?: string) => void | Promise<void> }) {
  const { can } = useSession();
  const ask = useConfirm();
  const editText = can("catalog.edit");
  const editPrice = can("price.edit");
  const editSections = can("menu.edit");
  // People who can only look (a branch manager reading the master catalog) get a plain Close.
  const viewOnly = !editText && !editPrice && !editSections;
  const current = sections.filter((s) => s.productIds.includes(product.id)).map((s) => s.id);
  const start = () => ({
    nameEn: product.name.en,
    nameAr: product.name.ar,
    descriptionEn: product.description.en,
    descriptionAr: product.description.ar,
    price: toPounds(product.price),
    sku: product.sku ?? "",
    posRef: product.posRef ?? "",
    badges: product.badges ?? [],
    dietary: product.dietary ?? [],
    sectionIds: current,
  });
  const [form, setForm] = useState(start);
  const sectionFind = useSectionFind(sections, form.sectionIds);
  const [dialog, setDialog] = useState<"modifiers" | "schedule" | null>(null);
  const { busy, error, setError, run } = useAction();
  // A different item opened in the same drawer starts fresh.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setForm(start()), [product.id]);

  const set = (k: "nameEn" | "nameAr" | "descriptionEn" | "descriptionAr" | "price" | "sku" | "posRef") => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const sizes = sizeGroup(product);
  /** A dish with no price of its own whose required choices carry the price (a box): its card price. */
  const byChoices = !sizes && !Number(form.price.trim() || 0) ? cheapestPrice(null, product.optionGroups).price : null;
  /** A value from the item's history, back in the form for the person to check and save. */
  const restore = (v: Restorable) => {
    if ("price" in v) return editPrice && !sizes && setForm((f) => ({ ...f, price: toPounds(v.price) }));
    if (editText) setForm((f) => ({ ...f, ...v }));
  };

  /** What changed against the item as it was opened, as the API's PATCH body. */
  const patch = () => {
    const body: Record<string, unknown> = {};
    if (editText) {
      if (form.nameEn !== product.name.en) body.nameEn = form.nameEn.trim();
      if (form.nameAr !== product.name.ar) body.nameAr = form.nameAr.trim();
      if (form.descriptionEn !== product.description.en) body.descriptionEn = form.descriptionEn.trim();
      if (form.descriptionAr !== product.description.ar) body.descriptionAr = form.descriptionAr.trim();
      if (form.sku.trim() !== (product.sku ?? "")) body.sku = form.sku.trim() || null;
      if (form.posRef.trim() !== (product.posRef ?? "")) body.posRef = form.posRef.trim() || null;
      if (!same(form.badges, product.badges ?? [])) body.badges = form.badges;
      if (!same(form.dietary, product.dietary ?? [])) body.dietary = form.dietary;
    }
    if (editPrice && !sizes) {
      const price = parsePounds(form.price);
      if (price === undefined) return "bad-price" as const;
      if (price !== product.price) body.price = price;
    }
    return body;
  };
  const body = patch();
  const sectionsChanged = editSections && !same(form.sectionIds, current);
  const dirty = body === "bad-price" || Object.keys(body).length > 0 || sectionsChanged;

  const close = async () => {
    if (dirty && !(await ask({ title: t("Close without saving?"), body: t("Your changes to this item will be lost."), confirmLabel: t("Discard changes"), danger: true }))) return;
    onClose();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Escape in an open picker in the drawer (a select, a colour picker) closes only that picker.
      if (e.defaultPrevented || document.querySelector('.drawer [aria-haspopup][aria-expanded="true"]')) return;
      if (e.key === "Escape" && !dialog) void close();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (body === "bad-price") return setError(t("Type the price as a number, for example 270 or 270.50."));
    if (!dirty) return onClose();
    const start: Record<string, unknown> = { nameEn: product.name.en, nameAr: product.name.ar, descriptionEn: product.description.en, descriptionAr: product.description.ar, sku: product.sku ?? null, posRef: product.posRef ?? null, price: product.price, badges: product.badges ?? [], dietary: product.dietary ?? [] };
    const ok = await run(async () => {
      // What each changed field held when the drawer opened, so the server can refuse a stale save.
      if (Object.keys(body).length) await api("PATCH", `/products/${product.id}`, { ...body, was: Object.fromEntries(Object.keys(body).map((k) => [k, start[k]])) });
      if (sectionsChanged) await api("PUT", `/products/${product.id}/sections`, { categoryIds: form.sectionIds });
      return true;
    });
    if (!ok) return;
    const name = nameOf({ en: form.nameEn, ar: form.nameAr });
    await onSaved("price" in body ? t("Saved \"{name}\". The new master price needs approval, then reaches guests after each branch publishes.", { name }) : t("Saved \"{name}\". Guests see it after each branch publishes.", { name }));
  };

  return (
    <div className="drawer-layer">
      <div className="drawer-scrim" onClick={() => void close()} />
      <form className="drawer" onSubmit={submit} aria-label={t("Edit {name}", { name: nameOf(product.name) })}>
        <header className="drawer-head">
          <div>
            <p className="eyebrow">{t("Master item")}</p>
            <h2>{mainName(form.nameEn, form.nameAr) || t("Untitled item")}</h2>
            {form.nameAr && form.nameEn && <OtherName en={form.nameEn} ar={form.nameAr} className="drawer-ar block" />}
          </div>
          <button type="button" className="ghost icon" onClick={() => void close()} aria-label={t("Close")}>
            <Glyph name="close" />
          </button>
        </header>
        <div className="drawer-body">
          <p className="muted small">{t("Changes here are the default for every branch. A branch's own price or availability still wins.")}</p>

          <DrawerSection title={t("General")}>
            <div className="bi-grid">
              <span className="bi-head">{t("English")}</span>
              <span className="bi-head" dir="rtl" lang="ar">
                العربية
              </span>
              <label>
                {t("Name")}
                <input value={form.nameEn} onChange={set("nameEn")} disabled={!editText} className={!form.nameEn.trim() ? "missing" : ""} />
              </label>
              <label dir="rtl" lang="ar">
                الاسم
                <input value={form.nameAr} onChange={set("nameAr")} disabled={!editText} className={!form.nameAr.trim() ? "missing" : ""} />
              </label>
              <label>
                {t("Description")}
                <textarea rows={3} value={form.descriptionEn} onChange={set("descriptionEn")} disabled={!editText} />
              </label>
              <label dir="rtl" lang="ar">
                الوصف
                <textarea rows={3} value={form.descriptionAr} onChange={set("descriptionAr")} disabled={!editText} />
              </label>
            </div>
            {!form.nameAr.trim() && <small className="field-note">{t("No Arabic name: guests reading Arabic will see the English one.")}</small>}
          </DrawerSection>

          {editText && (
            <DrawerSection title={t("Photo")}>
              <DishPhoto productId={product.id} name={nameOf({ en: form.nameEn, ar: form.nameAr }) || nameOf(product.name)} photo={product.photo ?? null} onChanged={() => void onChangedInPlace()} />
            </DrawerSection>
          )}

          <DrawerSection title={t("Pricing")}>
            {sizes ? (
              <>
                <p className="kv">
                  {sizes.options.map((o) => (
                    <span key={o.id}>
                      {nameOf(o.name)} <strong>{money(o.price)}</strong>
                    </span>
                  ))}
                </p>
                <small className="muted">{t("Sizes carry the full price. Change them in Modifiers.")}</small>
              </>
            ) : (
              <label className="narrow">
                {t("Master price (EGP)")}
                <input inputMode="decimal" value={form.price} onChange={set("price")} disabled={!editPrice} placeholder={t("No price")} className={form.price.trim() || byChoices !== null ? "num-input" : "num-input missing"} />
              </label>
            )}
            {byChoices !== null && <small className="muted block">{t("Priced by its choices: guests see “from {price}”, the cheapest full pick.", { price: money(byChoices) })}</small>}
            <small className="muted block">{t("Branches without their own price use this. Master price changes need approval before they publish.")}</small>
          </DrawerSection>

          <DrawerSection title={t("Menu sections")} aside={t("{shown} of {total}", { shown: form.sectionIds.length, total: sections.length })}>
            {sectionFind.box}
            {sections.length ? (
              <div className="check-columns">
                {sectionFind.shown.map((s) => (
                  <label key={s.id} className="check">
                    <input type="checkbox" checked={form.sectionIds.includes(s.id)} disabled={!editSections} onChange={() => setForm((f) => ({ ...f, sectionIds: toggle(f.sectionIds, s.id) }))} />
                    <span>{nameOf(s.name)}</span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="muted">{t("There are no sections yet.")}</p>
            )}
            {!form.sectionIds.length && <small className="field-note">{t("In no section, guests can't find this item.")}</small>}
          </DrawerSection>

          <DrawerSection
            title={t("Modifiers")}
            aside={
              (editText || editPrice) && (
                <button type="button" className="link" onClick={() => setDialog("modifiers")}>
                  {t("Manage modifiers")}
                </button>
              )
            }
          >
            {product.optionGroups.length ? (
              <ul className="plain-rows">
                {product.optionGroups.map((g) => (
                  <li key={g.id}>
                    <span>{nameOf(g.name)}</span>
                    <small className="muted">
                      {g.kind === "size" ? t("Size") : g.kind === "choice" ? t("Choice") : t("Extras")} · {tn(g.options.length, "{n} option", "{n} options")}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t("No modifier groups.")}</p>
            )}
          </DrawerSection>

          <DrawerSection title={t("Tags")}>
            <div className="tag-toggles">
              {BADGES.map((b: Badge) => (
                <TagToggle key={b} on={form.badges.includes(b)} disabled={!editText} onClick={() => setForm((f) => ({ ...f, badges: toggle(f.badges, b) }))}>
                  {BADGE_LABELS[b][lang() === "ar" ? "ar" : "en"]}
                </TagToggle>
              ))}
              {DIETARY.map((d: Dietary) => (
                <TagToggle key={d} on={form.dietary.includes(d)} disabled={!editText} onClick={() => setForm((f) => ({ ...f, dietary: toggle(f.dietary, d) }))}>
                  {DIETARY_LABELS[d][lang() === "ar" ? "ar" : "en"]}
                </TagToggle>
              ))}
            </div>
            <small className="muted">{t("Only tick dietary tags the kitchen confirms. Guests can filter by them.")}</small>
          </DrawerSection>

          <DrawerSection
            title={t("Availability schedule")}
            aside={
              editText && (
                <button type="button" className="link" onClick={() => setDialog("schedule")}>
                  {t("Edit schedule")}
                </button>
              )
            }
          >
            <p className="muted">{product.schedule ? scheduleText(product.schedule) : t("Always available")}</p>
            <small className="muted">{t("Each branch's sold out and hidden state is set in that branch.")}</small>
          </DrawerSection>

          <DrawerSection title={t("Internal references")}>
            <InternalRefsFields sku={form.sku} posRef={form.posRef} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} disabled={!editText} />
          </DrawerSection>

          <DrawerSection title={t("History")}>
            <ItemHistory key={product.id} productId={product.id} onRestore={editText || editPrice ? restore : undefined} />
            <small className="muted">{t("Branch prices and availability are in each branch's Publishing History.")}</small>
          </DrawerSection>
        </div>
        <footer className="drawer-foot">
          <Notice kind="error">{error}</Notice>
          <span className="muted small">{viewOnly ? t("View only: master items are changed by brand managers.") : dirty ? t("Unsaved changes") : t("No changes")}</span>
          <span className="spacer" />
          <button type="button" className="ghost" onClick={() => void close()}>
            {dirty ? t("Cancel") : t("Close")}
          </button>
          {!viewOnly && (
            <button className="primary" disabled={busy || !dirty}>
              {busy ? t("Saving…") : t("Save changes")}
            </button>
          )}
        </footer>
      </form>
      {dialog === "modifiers" && (
        <DishOptions
          product={product}
          onClose={() => setDialog(null)}
          onSaved={async (msg) => {
            setDialog(null);
            await onChangedInPlace(msg);
          }}
        />
      )}
      {dialog === "schedule" && (
        <DishHoursDialog
          product={product}
          onClose={() => setDialog(null)}
          onSaved={async (msg) => {
            setDialog(null);
            await onChangedInPlace(msg);
          }}
        />
      )}
    </div>
  );
}

function DrawerSection({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="drawer-section">
      <div className="drawer-section-head">
        <h3 className="eyebrow">{title}</h3>
        {aside && <span>{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function TagToggle({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`tag-toggle${on ? " on" : ""}`} aria-pressed={on} disabled={disabled} onClick={onClick}>
      {on ? "✓ " : ""}
      {children}
    </button>
  );
}
