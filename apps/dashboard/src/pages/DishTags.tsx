import { useState, type FormEvent } from "react";
import { BADGES, BADGE_LABELS, DIETARY, DIETARY_LABELS, type Badge, type Dietary } from "@menu/core";
import { api, type Product } from "../api";
import { useSession } from "../session";
import { Notice, useAction } from "../ui";

/**
 * A dish's badges (new, bestseller, spicy) and dietary attributes (vegetarian, vegan) in the
 * catalog row, with a small dialog to change them. Only what the merchant ticks reaches guests:
 * nothing is guessed from the dish name, and there are no allergen claims.
 */
export function DishTags({ product, onSaved }: { product: Product; onSaved: (msg: string) => void }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const shown = [...(product.badges ?? []).map((b) => BADGE_LABELS[b].en), ...(product.dietary ?? []).map((d) => DIETARY_LABELS[d].en)];
  return (
    <span className="dish-tags">
      {shown.map((t) => (
        <span key={t} className="pill">
          {t}
        </span>
      ))}
      {can("catalog.edit") && (
        <button type="button" className="link" onClick={() => setOpen(true)} aria-label={`Badges and dietary tags for ${product.name.en}`}>
          {shown.length ? "Change tags" : "Add tags"}
        </button>
      )}
      {open && (
        <EditTags
          product={product}
          onClose={() => setOpen(false)}
          onSaved={(msg) => {
            setOpen(false);
            onSaved(msg);
          }}
        />
      )}
    </span>
  );
}

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

function EditTags({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (msg: string) => void }) {
  const [badges, setBadges] = useState<Badge[]>(product.badges ?? []);
  const [dietary, setDietary] = useState<Dietary[]>(product.dietary ?? []);
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("PATCH", `/products/${product.id}`, { badges, dietary, was: { badges: product.badges ?? [], dietary: product.dietary ?? [] } }))) {
      onSaved(`Saved tags for "${product.name.en}". Guests see them after each branch publishes.`);
    }
  };

  const chips = <T extends string>(all: readonly T[], labels: Record<T, { en: string; ar: string }>, on: T[], set: (v: T[]) => void) => (
    <div className="chips">
      {all.map((v) => (
        <button key={v} type="button" className={`chip${on.includes(v) ? " on" : ""}`} aria-pressed={on.includes(v)} onClick={() => set(toggle(on, v))}>
          {labels[v].en} · <span lang="ar">{labels[v].ar}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={`Tags for ${product.name.en}`}>
        <h2>Badges and dietary tags</h2>
        <p className="muted">{product.name.en}</p>
        <div>
          <p className="label">Badges on the dish card</p>
          {chips(BADGES, BADGE_LABELS, badges, setBadges)}
        </div>
        <div>
          <p className="label">Dietary</p>
          {chips(DIETARY, DIETARY_LABELS, dietary, setDietary)}
          <small className="muted">Only tick what the kitchen confirms. Guests can filter the menu by these.</small>
        </div>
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
