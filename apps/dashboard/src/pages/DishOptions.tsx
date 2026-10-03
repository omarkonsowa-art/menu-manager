import { useState, type FormEvent } from "react";
import { api, type OptionGroup, type Product } from "../api";
import { useSession } from "../session";
import { Notice, parsePounds, toPounds, useAction } from "../ui";

type Kind = OptionGroup["kind"];

interface OptionRow {
  key: string;
  id?: string;
  nameEn: string;
  nameAr: string;
  price: string;
}

interface GroupRow {
  key: string;
  id?: string;
  kind: Kind;
  nameEn: string;
  nameAr: string;
  min: string;
  max: string;
  options: OptionRow[];
}

const KIND_LABEL: Record<Kind, string> = { size: "Sizes", choice: "Choice", extra: "Extras" };
const KIND_HELP: Record<Kind, string> = {
  size: "Guests pick exactly one size. Each size carries the full price of the dish, and the card shows the cheapest as a \"from\" price.",
  choice: "Guests pick from these, for example a sauce or a side. Prices are added to the dish price (often 0). Leave min and max empty for exactly one.",
  extra: "Optional add-ons. Prices are added to the dish price. Leave max empty for no limit.",
};
const NEW_NAME: Record<Kind, [string, string]> = { size: ["Size", "الحجم"], choice: ["Choose", "اختر"], extra: ["Extras", "إضافات"] };

let seq = 0;
const key = () => `new${++seq}`;

const fromProduct = (p: Product): GroupRow[] =>
  p.optionGroups.map((g) => ({
    key: g.id,
    id: g.id,
    kind: g.kind,
    nameEn: g.name.en,
    nameAr: g.name.ar,
    min: g.min == null ? "" : String(g.min),
    max: g.max == null ? "" : String(g.max),
    options: g.options.map((o) => ({ key: o.id, id: o.id, nameEn: o.name.en, nameAr: o.name.ar, price: toPounds(o.price) })),
  }));

/** Swap an item with its neighbour; returns the list unchanged at either end. */
function move<T>(list: T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/**
 * A dish's sizes, choices and extras, with master prices. Saved to the draft like any catalog
 * edit; each branch can still set its own option prices and mark single options sold out.
 */
export function DishOptions({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (msg: string) => void }) {
  const { can } = useSession();
  const [groups, setGroups] = useState<GroupRow[]>(() => fromProduct(product));
  const { busy, error, setError, run } = useAction();
  const editable = can("catalog.edit");
  const prices = can("price.edit");
  const hasSizes = groups.some((g) => g.kind === "size");

  const setGroup = (i: number, patch: Partial<GroupRow>) => setGroups((list) => list.map((g, k) => (k === i ? { ...g, ...patch } : g)));
  const setOption = (i: number, j: number, patch: Partial<OptionRow>) =>
    setGroups((list) => list.map((g, k) => (k === i ? { ...g, options: g.options.map((o, m) => (m === j ? { ...o, ...patch } : o)) } : g)));
  const addGroup = (kind: Kind) =>
    setGroups((list) => [
      ...list,
      { key: key(), kind, nameEn: NEW_NAME[kind][0], nameAr: NEW_NAME[kind][1], min: "", max: "", options: [{ key: key(), nameEn: "", nameAr: "", price: kind === "size" ? toPounds(product.price) : "0" }] },
    ]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let body;
    try {
      body = toBody();
    } catch (x) {
      return setError(x instanceof Error ? x.message : String(x));
    }
    if (await run(() => api("PUT", `/products/${product.id}/option-groups`, { groups: body }))) {
      onSaved(`Saved sizes and extras for "${product.name.en}". Guests see them after each branch publishes.`);
    }
  };

  /** The groups as the API takes them. Throws with a readable message when a number is mistyped. */
  const toBody = () => {
    const body = [];
    for (const g of groups) {
      const limit = (v: string, what: string) => {
        if (!v.trim()) return null;
        if (!/^\d+$/.test(v.trim())) throw new Error(`${g.nameEn || g.nameAr}: the ${what} must be a whole number`);
        return Number(v);
      };
      const options = [];
      for (const o of g.options) {
        const price = parsePounds(o.price);
        if (price === undefined || price === null) throw new Error(`${g.nameEn || g.nameAr}, ${o.nameEn || o.nameAr || "new option"}: type the price as a number, for example 30 or 0`);
        options.push({ ...(o.id ? { id: o.id } : {}), nameEn: o.nameEn, nameAr: o.nameAr, price });
      }
      body.push({ ...(g.id ? { id: g.id } : {}), kind: g.kind, nameEn: g.nameEn, nameAr: g.nameAr, min: g.kind === "size" ? null : limit(g.min, "minimum"), max: g.kind === "size" ? null : limit(g.max, "maximum"), options });
    }
    return body;
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form
        className="dialog wide"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void submit(e)}
        aria-label={`Sizes and extras for ${product.name.en}`}
      >
        <h2>Sizes and extras: {product.name.en}</h2>
        {groups.length === 0 && <p className="muted">This dish has no sizes, choices or extras. Add a group below.</p>}
        {groups.map((g, i) => (
          <fieldset key={g.key} className="option-group" disabled={!editable && !prices}>
            <legend>
              {KIND_LABEL[g.kind]}
              <span className="row-end inline">
                <button type="button" className="ghost" aria-label={`Move ${g.nameEn} up`} disabled={!editable || i === 0} onClick={() => setGroups((l) => move(l, i, -1))}>
                  ↑
                </button>
                <button type="button" className="ghost" aria-label={`Move ${g.nameEn} down`} disabled={!editable || i === groups.length - 1} onClick={() => setGroups((l) => move(l, i, 1))}>
                  ↓
                </button>
                <button type="button" className="ghost danger" disabled={!editable} onClick={() => setGroups((l) => l.filter((_, k) => k !== i))}>
                  Remove group
                </button>
              </span>
            </legend>
            <small className="muted">{KIND_HELP[g.kind]}</small>
            <div className="grid-2">
              <label>
                Group name (English)
                <input value={g.nameEn} onChange={(e) => setGroup(i, { nameEn: e.target.value })} disabled={!editable} />
              </label>
              <label>
                اسم المجموعة (عربي)
                <input dir="rtl" lang="ar" value={g.nameAr} onChange={(e) => setGroup(i, { nameAr: e.target.value })} disabled={!editable} />
              </label>
            </div>
            {g.kind !== "size" && (
              <div className="limits">
                <label>
                  Guests choose at least
                  <input inputMode="numeric" value={g.min} placeholder={g.kind === "choice" ? "1" : "0"} onChange={(e) => setGroup(i, { min: e.target.value })} disabled={!editable} aria-label={`Minimum for ${g.nameEn}`} />
                </label>
                <label>
                  and at most
                  <input inputMode="numeric" value={g.max} placeholder={g.kind === "choice" ? "1" : "no limit"} onChange={(e) => setGroup(i, { max: e.target.value })} disabled={!editable} aria-label={`Maximum for ${g.nameEn}`} />
                </label>
              </div>
            )}
            <table className="table option-table">
              <thead>
                <tr>
                  <th>Option (English)</th>
                  <th>الخيار (عربي)</th>
                  <th className="num">{g.kind === "size" ? "Price (EGP)" : "Adds (EGP)"}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {g.options.map((o, j) => (
                  <tr key={o.key}>
                    <td>
                      <input value={o.nameEn} onChange={(e) => setOption(i, j, { nameEn: e.target.value })} disabled={!editable} aria-label={`${g.nameEn} option ${j + 1} name`} />
                    </td>
                    <td>
                      <input dir="rtl" lang="ar" value={o.nameAr} onChange={(e) => setOption(i, j, { nameAr: e.target.value })} disabled={!editable} aria-label={`${g.nameEn} option ${j + 1} Arabic name`} />
                    </td>
                    <td className="num">
                      <input className="price" inputMode="decimal" value={o.price} onChange={(e) => setOption(i, j, { price: e.target.value })} disabled={!prices} aria-label={`${g.nameEn} option ${j + 1} price`} />
                    </td>
                    <td className="actions">
                      <button type="button" className="ghost" aria-label="Move up" disabled={!editable || j === 0} onClick={() => setGroup(i, { options: move(g.options, j, -1) })}>
                        ↑
                      </button>
                      <button type="button" className="ghost" aria-label="Move down" disabled={!editable || j === g.options.length - 1} onClick={() => setGroup(i, { options: move(g.options, j, 1) })}>
                        ↓
                      </button>
                      <button type="button" className="ghost danger" aria-label={`Remove ${o.nameEn || "option"}`} disabled={!editable} onClick={() => setGroup(i, { options: g.options.filter((_, m) => m !== j) })}>
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {editable && (
              <div>
                <button type="button" className="ghost" onClick={() => setGroup(i, { options: [...g.options, { key: key(), nameEn: "", nameAr: "", price: "0" }] })}>
                  + Add option
                </button>
              </div>
            )}
          </fieldset>
        ))}
        {editable && (
          <div className="row-end" style={{ justifyContent: "flex-start" }}>
            {!hasSizes && (
              <button type="button" className="ghost" onClick={() => addGroup("size")}>
                + Add sizes
              </button>
            )}
            <button type="button" className="ghost" onClick={() => addGroup("choice")}>
              + Add a choice
            </button>
            <button type="button" className="ghost" onClick={() => addGroup("extra")}>
              + Add extras
            </button>
          </div>
        )}
        {!prices && <small className="muted">You can't change master prices, so option prices are read-only here.</small>}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || (!editable && !prices)}>
            {busy ? "Saving…" : "Save to draft"}
          </button>
        </div>
      </form>
    </div>
  );
}
