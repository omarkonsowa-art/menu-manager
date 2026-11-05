import { Select } from "../Select";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import type { Localized } from "@menu/core";
import { api, get, type Catalog } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Loading, Notice, toPounds, useAction, useLoad } from "../ui";
import { lname } from "../branchModel";
import { nm, t, tn, tx } from "../i18n";
import { useSectionFind } from "../SectionFind";

/* ----- shapes returned by the bulk endpoints ----- */

export type PriceChange = { set: number; round?: number } | { percent: number; round?: number } | { amount: number; round?: number };
type PriceLine = { productId: string; name: Localized; before: number | null; after: number | null; sizes: { optionId: string; name: Localized; before: number; after: number }[] };
type PricesResult = { applied: boolean; changes: PriceLine[]; unchanged: number };
type DishState = { active: boolean; availability: string | null; price: number | null };
type BranchLine = { branchId: string; productId: string; name: Localized; before: DishState; after: DishState };
type BranchResult = { applied: boolean; branches: { branchId: string; name: string; changes: number; publishedAvailability?: string | null }[]; changes: BranchLine[] };

const egp = (minor: number | null) => (minor == null ? t("no price") : toPounds(minor));
/** Shown through t(). */
const AVAILABILITY: Record<string, string> = { available: "available", sold_out: "sold out", hidden: "hidden" };

/**
 * A card title with one button on its row that picks every item in the card, or clears them once all
 * are picked. In "Which dishes" it picks every section, which is every dish.
 */
function PickHead({ title, label, all, chosen, onChange }: { title: string; label?: boolean; all: string[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const every = all.length > 0 && all.every((id) => chosen.includes(id));
  return (
    <div className="pick-head">
      {label ? <p className="label">{title}</p> : <h2>{title}</h2>}
      {all.length > 1 && (
        <button type="button" className="small-button" onClick={() => onChange(every ? chosen.filter((id) => !all.includes(id)) : [...new Set([...chosen, ...all])])}>
          {every ? t("Clear all") : t("Select all")}
        </button>
      )}
    </div>
  );
}

/** Pick dishes by section or one by one. Sections pick every dish in them. */
function DishPicker({ catalog, productIds, categoryIds, onChange }: { catalog: Catalog; productIds: string[]; categoryIds: string[]; onChange: (p: string[], c: string[]) => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const inSections = new Set(catalog.categories.filter((c) => categoryIds.includes(c.id)).flatMap((c) => c.productIds));
  const matches = q ? catalog.products.filter((p) => `${p.name.en} ${p.name.ar}`.toLowerCase().includes(q)).slice(0, 40) : [];
  const total = new Set([...inSections, ...productIds]).size;
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const sectionFind = useSectionFind(catalog.categories, categoryIds);
  return (
    <div className="stack">
      <div>
        <p className="label">{t("Whole sections")}</p>
        {sectionFind.box}
        <div className="chips">
          {sectionFind.shown.map((c) => (
            <button key={c.id} type="button" className={`chip${categoryIds.includes(c.id) ? " on" : ""}`} aria-pressed={categoryIds.includes(c.id)} onClick={() => onChange(productIds, toggle(categoryIds, c.id))}>
              {lname(c.name)}
            </button>
          ))}
        </div>
      </div>
      <label>
        {t("Or single dishes")}
        <input type="search" placeholder={t("Search dishes in English or Arabic")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {matches.length > 0 && (
        <>
        <PickHead title={tn(matches.length, "{n} dish found", "{n} dishes found")} label all={matches.filter((p) => !inSections.has(p.id)).map((p) => p.id)} chosen={productIds} onChange={(p) => onChange(p, categoryIds)} />
        <div className="check-list">
          {matches.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={productIds.includes(p.id) || inSections.has(p.id)} disabled={inSections.has(p.id)} onChange={() => onChange(toggle(productIds, p.id), categoryIds)} />
              <span>{lname(p.name)}</span>
              <small className="muted">{egp(p.price)}</small>
            </label>
          ))}
        </div>
        </>
      )}
      <p className="muted small">{total ? tn(total, "{n} dish chosen.", "{n} dishes chosen.") : t("No dishes chosen yet.")}</p>
    </div>
  );
}

/** A price change in pounds as staff type it, turned into the API's piastres. */
export function usePriceChange() {
  const [kind, setKind] = useState<"percent" | "amount" | "set">("percent");
  const [value, setValue] = useState("");
  const [round, setRound] = useState("");
  const n = Number(value.trim());
  const valid = value.trim() !== "" && Number.isFinite(n) && (kind !== "set" || n >= 0);
  const r = round ? { round: Math.round(Number(round) * 100) } : {};
  const change: PriceChange | null = !valid ? null : kind === "percent" ? { percent: n, ...r } : kind === "amount" ? { amount: Math.round(n * 100), ...r } : { set: Math.round(n * 100), ...r };
  const ui = (
    <div className="grid-3">
      <label>
        {t("Change")}
        <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="percent">{t("Up or down by a percent")}</option>
          <option value="amount">{t("Up or down by an amount")}</option>
          <option value="set">{t("Set every price to")}</option>
        </Select>
      </label>
      <label>
        {kind === "percent" ? t("Percent (use − to lower)") : kind === "amount" ? t("EGP (use − to lower)") : t("EGP")}
        <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === "percent" ? "10" : kind === "amount" ? "5" : "100"} />
      </label>
      <label>
        {t("Round to")}
        <Select value={round} onChange={(e) => setRound(e.target.value)}>
          <option value="">{t("Don't round")}</option>
          <option value="0.5">{t("{amount} EGP", { amount: "0.50" })}</option>
          <option value="1">{t("{amount} EGP", { amount: 1 })}</option>
          <option value="5">{t("{amount} EGP", { amount: 5 })}</option>
          <option value="10">{t("{amount} EGP", { amount: 10 })}</option>
        </Select>
      </label>
    </div>
  );
  return { change, ui };
}

/**
 * Many changes in one step: master prices, dishes across branches, and sections from another brand.
 * Each one is previewed first. Guests see the result after the branches publish.
 */
export function Bulk() {
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const catalog = useLoad(() => get<Catalog>(`/brands/${brandId}/catalog`), [brandId]);
  const tabs = [
    can("price.edit") && ["prices", t("Master prices")],
    (can("branch.assign") || can("branch.price.edit") || can("availability.submit") || can("availability.publish")) && ["branches", t("Dishes at branches")],
    can("catalog.edit") && can("price.edit") && can("menu.edit") && brands.length > 1 && ["reuse", t("Sections from another brand")],
  ].filter(Boolean) as [string, string][];
  const [tab, setTab] = useState(tabs[0]?.[0] ?? "prices");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Bulk edit")}</h1>
          <p className="muted">{t("{brand}: preview first, then save to the draft. Guests see it after the branches publish.", { brand: nm(brand) })}</p>
        </div>
        {tabs.length > 1 && (
          <div className="segmented" role="group" aria-label={t("What to change")}>
            {tabs.map(([k, label]) => (
              <button key={k} className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {catalog.error && <Notice kind="error">{catalog.error}</Notice>}
      {!catalog.data ? (
        <Loading what={t("the catalog")} />
      ) : tabs.length === 0 ? (
        <Notice>{t("You can't change prices or branch dishes for this brand.")}</Notice>
      ) : tab === "prices" ? (
        <MasterPrices brandId={brandId!} catalog={catalog.data} onSaved={() => void catalog.reload()} />
      ) : tab === "branches" ? (
        <BranchDishes brandId={brandId!} catalog={catalog.data} />
      ) : (
        <ReuseSections brandId={brandId!} onSaved={() => void catalog.reload()} />
      )}
    </>
  );
}

function MasterPrices({ brandId, catalog, onSaved }: { brandId: string; catalog: Catalog; onSaved: () => void }) {
  const [productIds, setProductIds] = useState<string[]>([]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const { change, ui } = usePriceChange();
  const [previewed, setPreviewed] = useState<{ key: string; result: PricesResult } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const body = { productIds, categoryIds, change };
  const chosen = productIds.length + categoryIds.length > 0;
  // A preview only counts for the exact change it was made for: editing anything hides it, and a late answer for an older change never shows.
  const key = JSON.stringify(body);
  const preview = previewed?.key === key ? previewed.result : null;

  const check = async () => {
    setDone(null);
    const r = await run(() => api<PricesResult>("POST", `/brands/${brandId}/bulk/prices`, { ...body, dryRun: true }));
    setPreviewed(r ? { key, result: r } : null);
  };
  const apply = async () => {
    const r = await run(() => api<PricesResult>("POST", `/brands/${brandId}/bulk/prices`, body));
    if (r) {
      setPreviewed(null);
      setDone(tn(r.changes.length, "{n} master price changed in the draft.", "{n} master prices changed in the draft."));
      onSaved();
    }
  };

  return (
    <div className="stack">
      <section className="card stack">
        <PickHead title={t("Which dishes")} all={catalog.categories.map((c) => c.id)} chosen={categoryIds} onChange={setCategoryIds} />
        <DishPicker catalog={catalog} productIds={productIds} categoryIds={categoryIds} onChange={(p, c) => (setProductIds(p), setCategoryIds(c))} />
      </section>
      <section className="card stack">
        <h2>{t("How the price changes")}</h2>
        {ui}
        <p className="muted small">{t("Size prices move with the dish. Add-on and choice prices stay as they are.")}</p>
        <div className="row-end">
          <button disabled={busy || !chosen || !change} onClick={() => void check()}>
            {t("Preview the new prices")}
          </button>
        </div>
      </section>
      <Notice kind="error">{error}</Notice>
      {done && (
        <Notice kind="success">
          {done} {tx("{publish} when you're ready.", { publish: <Link to={`/brands/${brandId}/publish`}>{t("Publish the branches")}</Link> })}
        </Notice>
      )}
      {preview && (
        <section className="card stack">
          <h2>
            {preview.unchanged
              ? tn(preview.changes.length, "{n} price will change, {unchanged} stay the same", "{n} prices will change, {unchanged} stay the same", { unchanged: preview.unchanged })
              : tn(preview.changes.length, "{n} price will change", "{n} prices will change")}
          </h2>
          <table className="table">
            <thead>
              <tr>
                <th>{t("Dish")}</th>
                <th>{t("Now")}</th>
                <th>{t("New")}</th>
              </tr>
            </thead>
            <tbody>
              {preview.changes.slice(0, 100).map((x) => (
                <tr key={x.productId}>
                  <td>{lname(x.name)}</td>
                  <td>
                    {egp(x.before)}
                    {x.sizes.map((s) => (
                      <div key={s.optionId} className="muted small">
                        {lname(s.name)}: {egp(s.before)}
                      </div>
                    ))}
                  </td>
                  <td>
                    <strong>{egp(x.after)}</strong>
                    {x.sizes.map((s) => (
                      <div key={s.optionId} className="small">
                        {lname(s.name)}: {egp(s.after)}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.changes.length > 100 && <p className="muted small">{t("and {n} more", { n: preview.changes.length - 100 })}</p>}
          <div className="row-end">
            <button className="primary" disabled={busy || !preview.changes.length} onClick={() => void apply()}>
              {tn(preview.changes.length, "Save {n} new price to the draft", "Save {n} new prices to the draft")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

type BranchAction = "add" | "remove" | "available" | "sold_out" | "hidden" | "price" | "master";

/** What a dish looks like at a branch, in a few words. */
const describe = (s: DishState) => {
  if (!s.active) return t("not on the menu");
  const state = t(AVAILABILITY[s.availability ?? "available"]!);
  return s.price != null ? t("{state}, branch price {price}", { state, price: egp(s.price) }) : state;
};

function BranchDishes({ brandId, catalog }: { brandId: string; catalog: Catalog }) {
  const { branches } = useOrg();
  const { can } = useSession();
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const [branchIds, setBranchIds] = useState<string[]>(brandBranches.map((b) => b.id));
  const [productIds, setProductIds] = useState<string[]>([]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [action, setAction] = useState<BranchAction>(can("availability.publish") || can("availability.submit") ? "sold_out" : "add");
  const { change, ui } = usePriceChange();
  const [previewed, setPreviewed] = useState<{ key: string; result: BranchResult } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const actions: [BranchAction, string, boolean][] = [
    ["available", t("Mark available"), can("availability.publish") || can("availability.submit")],
    ["sold_out", t("Mark sold out for today (back at 5 am)"), can("availability.publish") || can("availability.submit")],
    ["hidden", t("Hide from guests"), can("availability.publish") || can("availability.submit")],
    ["add", t("Put on these branches' menus"), can("branch.assign")],
    ["remove", t("Take off these branches' menus"), can("branch.assign")],
    ["price", t("Change the branch price"), can("branch.price.edit")],
    ["master", t("Go back to the master price"), can("branch.price.edit")],
  ];
  const what =
    action === "add" ? { active: true } :
    action === "remove" ? { active: false } :
    action === "price" ? (change ? { priceOverride: change } : null) :
    action === "master" ? { priceOverride: null } :
    action === "sold_out" ? { availability: action, forToday: true } :
    { availability: action };
  const body = what && { branchIds, productIds, categoryIds, ...what };
  const ready = !!body && branchIds.length > 0 && productIds.length + categoryIds.length > 0;
  const key = JSON.stringify(body);
  const preview = previewed?.key === key ? previewed.result : null;
  const branchName = (id: string) => nm(brandBranches.find((b) => b.id === id)) || t("A branch");

  const check = async () => {
    setDone(null);
    const r = await run(() => api<BranchResult>("POST", `/brands/${brandId}/bulk/branch-products`, { ...body, dryRun: true }));
    setPreviewed(r ? { key, result: r } : null);
  };
  const apply = async () => {
    const r = await run(() => api<BranchResult>("POST", `/brands/${brandId}/bulk/branch-products`, body));
    if (r) {
      setPreviewed(null);
      const live = r.branches.filter((b) => b.publishedAvailability).map((b) => nm(brandBranches.find((x) => x.id === b.branchId)) || b.name);
      const saved = tn(r.changes.length, "{n} change saved.", "{n} changes saved.");
      setDone(live.length ? `${saved} ${t("Sold-out changes are already live at {branches}.", { branches: live.join(", ") })}` : saved);
    }
  };

  return (
    <div className="stack">
      <section className="card stack">
        <PickHead title={t("Which branches")} all={brandBranches.map((b) => b.id)} chosen={branchIds} onChange={setBranchIds} />
        <div className="check-list">
          {brandBranches.map((b) => (
            <label key={b.id} className="check">
              <input type="checkbox" checked={branchIds.includes(b.id)} onChange={() => (setBranchIds((ids) => (ids.includes(b.id) ? ids.filter((x) => x !== b.id) : [...ids, b.id])))} />
              <span>{nm(b)}</span>
            </label>
          ))}
        </div>
      </section>
      <section className="card stack">
        <PickHead title={t("Which dishes")} all={catalog.categories.map((c) => c.id)} chosen={categoryIds} onChange={setCategoryIds} />
        <DishPicker catalog={catalog} productIds={productIds} categoryIds={categoryIds} onChange={(p, c) => (setProductIds(p), setCategoryIds(c))} />
      </section>
      <section className="card stack">
        <h2>{t("What to do")}</h2>
        <div className="chips">
          {actions
            .filter(([, , ok]) => ok)
            .map(([k, label]) => (
              <button key={k} type="button" className={`chip${action === k ? " on" : ""}`} aria-pressed={action === k} onClick={() => setAction(k)}>
                {label}
              </button>
            ))}
        </div>
        {action === "price" && (
          <>
            {ui}
            <p className="muted small">{t("Works from each branch's current price (its own, or the master price).")}</p>
          </>
        )}
        <div className="row-end">
          <button disabled={busy || !ready} onClick={() => void check()}>
            {t("Preview")}
          </button>
        </div>
      </section>
      <Notice kind="error">{error}</Notice>
      {done && (
        <Notice kind="success">
          {done} {tx("{publish} for the rest to reach guests.", { publish: <Link to={`/brands/${brandId}/publish`}>{t("Publish the branches")}</Link> })}
        </Notice>
      )}
      {preview && (
        <section className="card stack">
          <h2>{preview.branches.map((b) => `${nm(brandBranches.find((x) => x.id === b.branchId)) || b.name}: ${tn(b.changes, "{n} change", "{n} changes")}`).join(" · ")}</h2>
          {preview.changes.length === 0 ? (
            <p className="muted">{t("Nothing would change. Dishes a branch doesn't sell are only touched by \"Put on these branches' menus\".")}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Branch")}</th>
                  <th>{t("Dish")}</th>
                  <th>{t("Now")}</th>
                  <th>{t("After")}</th>
                </tr>
              </thead>
              <tbody>
                {preview.changes.slice(0, 100).map((x) => (
                  <tr key={`${x.branchId}:${x.productId}`}>
                    <td>{branchName(x.branchId)}</td>
                    <td>{lname(x.name)}</td>
                    <td className="muted">{describe(x.before)}</td>
                    <td>{describe(x.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {preview.changes.length > 100 && <p className="muted small">{t("and {n} more", { n: preview.changes.length - 100 })}</p>}
          <div className="row-end">
            <button className="primary" disabled={busy || !preview.changes.length} onClick={() => void apply()}>
              {tn(preview.changes.length, "Save {n} change", "Save {n} changes")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/** Copy sections, with their dishes, from another brand of the organization. */
function ReuseSections({ brandId, onSaved }: { brandId: string; onSaved: () => void }) {
  const { brands } = useOrg();
  const others = brands.filter((b) => b.id !== brandId);
  const [fromBrandId, setFromBrandId] = useState(others[0]?.id ?? "");
  const source = useLoad(async () => (fromBrandId ? get<Catalog>(`/brands/${fromBrandId}/catalog`) : null), [fromBrandId]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const copyFind = useSectionFind(source.data?.categories ?? [], categoryIds);
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const dishes = useMemo(() => new Set(source.data?.categories.filter((c) => categoryIds.includes(c.id)).flatMap((c) => c.productIds)).size, [source.data, categoryIds]);

  const copy = async () => {
    const r = await run(() => api<{ sections: { dishes: number; newDishes: number }[] }>("POST", `/brands/${brandId}/categories/copy`, { fromBrandId, categoryIds }));
    if (r) {
      const added = r.sections.reduce((a, s) => a + s.newDishes, 0);
      const copied = tn(r.sections.length, "Copied {n} section to the catalog draft.", "Copied {n} sections to the catalog draft.");
      const fresh = added < dishes ? tn(added, "{n} new dish added; dishes copied before were reused.", "{n} new dishes added; dishes copied before were reused.") : tn(added, "{n} new dish added.", "{n} new dishes added.");
      setDone(`${copied} ${fresh}`);
      setCategoryIds([]);
      onSaved();
    }
  };

  return (
    <section className="card stack">
      <PickHead title={t("Sections to copy")} all={source.data?.categories.map((c) => c.id) ?? []} chosen={categoryIds} onChange={setCategoryIds} />
      <label>
        {t("Copy from")}
        <Select value={fromBrandId} onChange={(e) => (setFromBrandId(e.target.value), setCategoryIds([]))}>
          {others.map((b) => (
            <option key={b.id} value={b.id}>
              {nm(b)}
            </option>
          ))}
        </Select>
      </label>
      {source.error && <Notice kind="error">{source.error}</Notice>}
      {!source.data ? (
        <Loading />
      ) : (
        <>
        {copyFind.box}
        <div className="check-list">
          {copyFind.shown.map((c) => (
            <label key={c.id} className="check">
              <input type="checkbox" checked={categoryIds.includes(c.id)} onChange={() => setCategoryIds((ids) => (ids.includes(c.id) ? ids.filter((x) => x !== c.id) : [...ids, c.id]))} />
              <span>{lname(c.name)}</span>
              <small className="muted">{tn(c.productIds.length, "{n} dish", "{n} dishes")}</small>
            </label>
          ))}
        </div>
        </>
      )}
      <p className="muted small">{t("Each section is copied with its dishes: names, descriptions, photos, prices and options. Later changes in one brand don't affect the other.")}</p>
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{done}</Notice>
      <div className="row-end">
        <button className="primary" disabled={busy || !categoryIds.length} onClick={() => void copy()}>
          {categoryIds.length ? tn(categoryIds.length, "Copy {n} section", "Copy {n} sections") : t("Copy sections")}
        </button>
      </div>
    </section>
  );
}
