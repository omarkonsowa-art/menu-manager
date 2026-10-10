import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { SAVED_EVENT, api, get, type BranchProduct, type Catalog, type DraftPreview, type Promotion } from "../api";
import { PendingItemsProvider, UnpublishedTag, usePendingItems } from "../UnpublishedChanges";
import { useConfirm } from "../Confirm";
import { Glyph, useOrg } from "../Shell";
import { useSession } from "../session";
import { Loading, MenuItem, Notice, Popover, dateTime, money, parsePounds, toPounds, useLoad, useStored } from "../ui";
import { normalize } from "../catalogModel";
import { branchCounts, hasPriceOverride } from "../branchModel";
import { StatusMark } from "./Catalog";

type Filter = "all" | "overridden" | "inherited" | "offer" | "sold_out" | "hidden" | "off";

/** A promotion running on an item right now, from the draft preview. */
interface Offer {
  price: number | null;
  was: number | null;
  names: string[];
}

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "overridden", label: "Overridden" },
  { key: "inherited", label: "Inherited" },
  { key: "offer", label: "On offer" },
  { key: "sold_out", label: "Sold out" },
  { key: "hidden", label: "Hidden" },
  { key: "off", label: "Not sold here" },
];

type Availability = "available" | "sold_out" | "hidden";
const AVAIL_LABEL: Record<Availability, string> = { available: "Available", sold_out: "Sold out", hidden: "Hidden" };
const OTHER = "__other";

/**
 * One branch's items: what it inherits from the Master Catalog, where it sets its own price, and
 * what is sold out or hidden. Sold-out changes by people who may publish them go live straight
 * away; everything else waits for Preview & Publish.
 */
export function BranchMenu() {
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const { data, error, setData, reload } = useLoad(() => get<BranchProduct[]>(`/branches/${branchId}/products`), [branchId]);
  const catalog = useLoad(async () => (branch ? get<Catalog>(`/brands/${branch.brandId}/catalog`) : null), [branch?.brandId]);
  const ask = useConfirm();
  const pendingItems = usePendingItems(branchId ? [branchId] : []);
  // Offers apply on top of the branch price; the draft preview has them worked out for right now.
  const offers = useLoad(async () => {
    if (!branch) return new Map<string, Offer>();
    const [preview, list] = await Promise.all([get<DraftPreview>(`/branches/${branch.id}/preview`), get<Promotion[]>(`/brands/${branch.brandId}/promotions?branchId=${branch.id}`)]);
    const names = new Map(list.map((x) => [x.id, x.nameEn || x.nameAr]));
    const out = new Map<string, Offer>();
    for (const [id, v] of Object.entries(preview.view?.prices ?? {}))
      if (v.promotionIds.length) out.set(id, { price: v.displayPrice, was: v.wasPrice, names: v.promotionIds.map((x) => names.get(x) ?? "An offer") });
    return out;
  }, [branch?.id, branch?.brandId]);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const again = () => {
      clearTimeout(t);
      t = setTimeout(() => void offers.reload(), 600);
    };
    window.addEventListener(SAVED_EVENT, again);
    return () => {
      clearTimeout(t);
      window.removeEventListener(SAVED_EVENT, again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offers.reload]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [toast, setToast] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [density, setDensity] = useStored<"comfortable" | "compact">("menu-manager:catalog-density", "comfortable");
  const [expanded, setExpanded] = useStored<string[] | null>(`menu-manager:branch-open:${branchId}`, null);
  const [closedWhileFiltering, setClosedWhileFiltering] = useState<string[]>([]);
  useEffect(() => setClosedWhileFiltering([]), [query, filter]);
  useEffect(() => {
    setSelected([]);
    setOpen(null);
  }, [branchId]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);
  const say = (text: string) => setToast({ kind: "success", text });
  const fail = (e: unknown) => setToast({ kind: "error", text: e instanceof Error ? e.message : String(e) });

  const visible = useMemo(() => {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    return new Set(
      (data ?? [])
        .filter((p) => {
          const text = normalize(`${p.name.en} ${p.name.ar} ${p.description.en} ${p.description.ar}`);
          if (words.some((w) => !text.includes(w))) return false;
          if (filter === "overridden") return p.active && hasPriceOverride(p);
          if (filter === "inherited") return p.active && !hasPriceOverride(p);
          if (filter === "offer") return p.active && !!offers.data?.has(p.id);
          if (filter === "sold_out") return p.active && p.availability === "sold_out";
          if (filter === "hidden") return p.active && p.availability === "hidden";
          if (filter === "off") return !p.active;
          return true;
        })
        .map((p) => p.id),
    );
  }, [data, query, filter, offers.data]);

  /** Items under the first section they appear in, so each item is listed (and edited) once. */
  const groups = useMemo(() => {
    if (!data) return [];
    const seen = new Set<string>();
    const out: { id: string; name: { en: string; ar: string }; ids: string[]; total: number }[] = [];
    for (const c of catalog.data?.categories ?? []) {
      const ids = c.productIds.filter((id) => !seen.has(id) && data.some((p) => p.id === id));
      ids.forEach((id) => seen.add(id));
      if (ids.length) out.push({ id: c.id, name: c.name, ids: ids.filter((id) => visible.has(id)), total: ids.length });
    }
    const rest = data.filter((p) => !seen.has(p.id)).map((p) => p.id);
    if (rest.length) out.push({ id: OTHER, name: { en: catalog.data ? "Not in any section" : "Items", ar: "" }, ids: rest.filter((id) => visible.has(id)), total: rest.length });
    return out;
  }, [data, catalog.data, visible]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading what="the branch items" />;

  const byId = new Map(data.map((p) => [p.id, p]));
  const counts = branchCounts(data);
  const filtering = !!query.trim() || filter !== "all";
  const shownGroups = filtering ? groups.filter((g) => g.ids.length) : groups;
  const openSet = new Set(expanded ?? (groups[0] ? [groups[0].id] : []));
  const isOpen = (id: string) => (filtering ? !closedWhileFiltering.includes(id) : openSet.has(id));
  const toggleOpen = (id: string) => {
    if (filtering) setClosedWhileFiltering((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
    else setExpanded(openSet.has(id) ? [...openSet].filter((x) => x !== id) : [...openSet, id]);
  };
  const allOpen = shownGroups.every((g) => isOpen(g.id));
  const setAll = (o: boolean) => {
    if (filtering) setClosedWhileFiltering(o ? [] : shownGroups.map((g) => g.id));
    else setExpanded(o ? shownGroups.map((g) => g.id) : []);
  };

  const patch = (id: string, next: Partial<BranchProduct>) => setData((list) => (list ?? []).map((x) => (x.id === id ? { ...x, ...next } : x)));

  const update = async (p: BranchProduct, body: Record<string, unknown>, describe: (live: boolean) => string) => {
    try {
      const res = await api<{ publishedAvailability: string | null; availability?: BranchProduct["availability"]; priceOverride?: number | null; soldOutUntil?: string | null }>("PUT", `/branches/${branchId}/products/${p.id}`, body);
      const active = body.active !== false;
      const override = active ? (res.priceOverride !== undefined ? res.priceOverride : p.priceOverride) : null;
      patch(p.id, { active, availability: active ? (res.availability ?? p.availability ?? "available") : null, priceOverride: override, effectivePrice: override ?? p.price, soldOutUntil: active ? (res.soldOutUntil ?? null) : null });
      say(describe(!!res.publishedAvailability));
    } catch (e) {
      fail(e);
    }
  };

  // Sold out means "for today" unless asked otherwise: it comes back by itself at 5 am, so nobody has to remember.
  const setAvailability = (p: BranchProduct, availability: Availability, untilSwitchedBack = false) =>
    update(p, { availability, ...(availability === "sold_out" && !untilSwitchedBack ? { forToday: true } : {}) }, (live) => {
      const what = availability === "sold_out" ? (untilSwitchedBack ? "sold out until you switch it back" : "sold out for today (back at 5 am)") : availability === "hidden" ? "hidden" : "available again";
      return live ? `"${p.name.en}" is ${what}. Guests see it now.` : `"${p.name.en}" is ${what} in the draft. It goes live at the next publish.`;
    });

  const setOverride = async (p: BranchProduct, text: string) => {
    const price = parsePounds(text);
    if (price === undefined) return fail(new Error("Type the price as a number, for example 270 or 270.50."));
    // Typing the master price is the same as using it.
    const next = price === p.price ? null : price;
    if (next === p.priceOverride) return;
    await update(p, { priceOverride: next }, () => (next === null ? `"${p.name.en}" uses the master price again in the draft.` : `"${p.name.en}" costs ${money(next)} at ${branch?.nameEn} in the draft. Publish to show it.`));
  };

  const setOptionOverride = async (p: BranchProduct, optionId: string, text: string) => {
    const price = parsePounds(text);
    if (price === undefined) return fail(new Error("Type the price as a number, for example 270 or 270.50."));
    if (price === (p.optionPriceOverrides[optionId] ?? null)) return;
    try {
      await api("PUT", `/branches/${branchId}/options/${optionId}/price`, { price });
      const next = { ...p.optionPriceOverrides };
      if (price === null) delete next[optionId];
      else next[optionId] = price;
      patch(p.id, { optionPriceOverrides: next });
      say(price === null ? "Modifier uses the master price again in the draft." : "Modifier price saved to the draft. Publish to show it.");
    } catch (e) {
      fail(e);
    }
  };

  const setOptionAvailability = async (p: BranchProduct, o: { id: string; name: { en: string } }, availability: Availability) => {
    try {
      const res = await api<{ publishedAvailability: string | null }>("PUT", `/branches/${branchId}/options/${o.id}/availability`, { availability });
      const next = { ...p.optionAvailability };
      if (availability === "available") delete next[o.id];
      else next[o.id] = availability;
      patch(p.id, { optionAvailability: next });
      const what = availability === "sold_out" ? "marked sold out" : availability === "hidden" ? "hidden" : "available again";
      say(res.publishedAvailability ? `"${p.name.en}, ${o.name.en}" is ${what}. Guests see it now.` : `"${p.name.en}, ${o.name.en}" is ${what} in the draft.`);
    } catch (e) {
      fail(e);
    }
  };

  /** Bulk changes for the ticked items at this branch, through the same endpoint as Bulk edit. */
  const bulk = async (body: Record<string, unknown>, done: string) => {
    if (!branch) return;
    try {
      await api("POST", `/brands/${branch.brandId}/bulk/branch-products`, { branchIds: [branchId], productIds: selected, ...body });
      setSelected([]);
      await reload();
      say(done);
    } catch (e) {
      fail(e);
    }
  };

  const mayAvailability = can("availability.publish") || can("availability.submit");
  const n = selected.length;

  return (
    <PendingItemsProvider value={pendingItems}>
    <div className={`catalog density-${density}`}>
      <div className="page-head">
        <div>
          <h1>Items &amp; Availability</h1>
          <p className="scope-counts">
            <span>
              <strong>{counts.sold}</strong> sold here
            </span>
            <button className="link quiet" onClick={() => setFilter("inherited")}>
              <strong>{counts.inherited}</strong> inherited
            </button>
            <button className="link quiet" onClick={() => setFilter("overridden")}>
              <strong>{counts.overridden}</strong> overridden
            </button>
            <button className="link quiet" onClick={() => setFilter(counts.unavailable && data.some((p) => p.availability === "sold_out") ? "sold_out" : "hidden")}>
              <strong>{counts.unavailable}</strong> unavailable
            </button>
            <button className="link quiet" onClick={() => setFilter("off")}>
              <strong>{counts.notSold}</strong> not sold here
            </button>
          </p>
        </div>
        <div className="head-actions">
          <Link className="button primary" to={`/branches/${branchId}/publish`}>
            Preview &amp; Publish
          </Link>
        </div>
      </div>
      <p className="muted small help-line">
        Prices left empty use the master price. {can("availability.publish") ? "Sold out and hidden changes go live immediately; " : ""}price and menu changes wait for Preview &amp; Publish.
      </p>

      <div className="filters">
        <div className="filter-row">
          <input type="search" className="search" placeholder="Search items · English or عربي" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search items" />
          <div className="segmented" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f.key} className={filter === f.key ? "on" : ""} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <div className="segmented density" role="group" aria-label="Row density">
            {(["comfortable", "compact"] as const).map((d) => (
              <button key={d} className={density === d ? "on" : ""} aria-pressed={density === d} onClick={() => setDensity(d)}>
                {d === "comfortable" ? "Comfortable" : "Compact"}
              </button>
            ))}
          </div>
        </div>
        <div className="filter-row secondary">
          <span className="muted small">{visible.size} {visible.size === 1 ? "item" : "items"} shown</span>
          <span className="spacer" />
          <button className="link quiet" onClick={() => setAll(!allOpen)}>
            {allOpen ? "Collapse all sections" : "Expand all sections"}
          </button>
        </div>
      </div>

      {shownGroups.length === 0 && <p className="muted empty">No items match.</p>}
      <div className="ledger-wrap" hidden={!shownGroups.length}>
        <table className="ledger catalog-ledger branch-ledger">
          <colgroup>
            <col className="c-check" />
            <col className="c-item" />
            <col className="c-master" />
            <col className="c-branch" />
            <col className="c-availability" />
            <col className="c-status" />
            <col className="c-more" />
          </colgroup>
          <thead>
            <tr>
              <th aria-label="Select" />
              <th>Item</th>
              <th className="num">Master</th>
              <th>{branch?.nameEn} price</th>
              <th>Availability</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          {shownGroups.map((g) => {
            const picked = g.ids.filter((id) => selected.includes(id));
            const all = g.ids.length > 0 && picked.length === g.ids.length;
            return (
              <tbody key={g.id} className={`group${isOpen(g.id) ? " open" : ""}`}>
                <tr className="group-row">
                  <td className="c-check">
                    {g.ids.length > 0 && (
                      <input
                        type="checkbox"
                        checked={all}
                        ref={(el) => {
                          if (el) el.indeterminate = picked.length > 0 && !all;
                        }}
                        onChange={(e) => setSelected((s) => (e.target.checked ? [...new Set([...s, ...g.ids])] : s.filter((x) => !g.ids.includes(x))))}
                        aria-label={`Select every shown item in ${g.name.en}`}
                      />
                    )}
                  </td>
                  <td colSpan={6}>
                    <button className="group-toggle" onClick={() => toggleOpen(g.id)} aria-expanded={isOpen(g.id)}>
                      <Glyph name={isOpen(g.id) ? "caret-down" : "caret-right"} />
                      <span className="group-title">{g.name.en || g.name.ar}</span>
                      <span className="group-count">{filtering && g.ids.length !== g.total ? `${g.ids.length} of ${g.total}` : g.total}</span>
                      {g.name.ar && (
                        <span className="group-ar" dir="rtl" lang="ar">
                          {g.name.ar}
                        </span>
                      )}
                    </button>
                  </td>
                </tr>
                {isOpen(g.id) &&
                  g.ids.map((id) => {
                    const p = byId.get(id)!;
                    return (
                      <BranchRow
                        key={id}
                        p={p}
                        offer={offers.data?.get(id)}
                        branchName={branch?.nameEn ?? "this branch"}
                        checked={selected.includes(id)}
                        onCheck={(on) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)))}
                        expanded={open === id}
                        onExpand={() => setOpen(open === id ? null : id)}
                        mayAvailability={mayAvailability}
                        onAvailability={(a, keep) => void setAvailability(p, a, keep)}
                        onPrice={(t) => void setOverride(p, t)}
                        onReset={() => void update(p, { priceOverride: null }, () => `"${p.name.en}" uses the master price again in the draft.`)}
                        onActive={(active) => void update(p, { active }, () => (active ? `"${p.name.en}" added to ${branch?.nameEn}'s draft menu.` : `"${p.name.en}" taken off ${branch?.nameEn}'s draft menu. Master data is unchanged.`))}
                        onOptionPrice={(optionId, t) => void setOptionOverride(p, optionId, t)}
                        onOptionAvailability={(o, a) => void setOptionAvailability(p, o, a)}
                      />
                    );
                  })}
              </tbody>
            );
          })}
        </table>
      </div>

      {n > 0 && (
        <div className="bulk-bar" role="region" aria-label="Bulk actions">
          <strong>{n} selected</strong>
          <span className="bulk-actions">
            {can("branch.price.edit") && <button onClick={() => void bulk({ priceOverride: null }, `${n} ${n === 1 ? "item uses" : "items use"} the master price again in the draft.`)}>Reset to master price</button>}
            {mayAvailability && <button title="Back at 5 am" onClick={() => void bulk({ availability: "sold_out", forToday: true }, `Marked ${n} sold out for today. ${n === 1 ? "It comes" : "They come"} back at 5 am.`)}>Sold out today</button>}
            {mayAvailability && <button onClick={() => void bulk({ availability: "available" }, `Made ${n} available.`)}>Available</button>}
            {mayAvailability && <button onClick={() => void bulk({ availability: "hidden" }, `Hid ${n}.`)}>Hide</button>}
            {can("branch.assign") && <button onClick={() => void bulk({ active: true }, `${n} on ${branch?.nameEn}'s draft menu.`)}>Sell here</button>}
            {can("branch.assign") && (
              <button
                className="ghost danger"
                onClick={async () => {
                  if (await ask({ title: `Stop selling ${n} ${n === 1 ? "item" : "items"} at ${branch?.nameEn}?`, body: "They leave this branch's menu on its next publish. The master catalog is unchanged.", confirmLabel: "Stop selling", danger: true })) await bulk({ active: false }, `Took ${n} off ${branch?.nameEn}'s draft menu.`);
                }}
              >
                Stop selling
              </button>
            )}
          </span>
          <span className="spacer" />
          <button className="ghost" onClick={() => setSelected([])}>
            Clear selection
          </button>
        </div>
      )}

      {toast && (
        <div className={`toast toast-${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          <button className="ghost icon" onClick={() => setToast(null)} aria-label="Dismiss">
            <Glyph name="close" />
          </button>
        </div>
      )}
    </div>
    </PendingItemsProvider>
  );
}

function BranchRow({
  p,
  offer,
  branchName,
  checked,
  onCheck,
  expanded,
  onExpand,
  mayAvailability,
  onAvailability,
  onPrice,
  onReset,
  onActive,
  onOptionPrice,
  onOptionAvailability,
}: {
  p: BranchProduct;
  offer?: Offer;
  branchName: string;
  checked: boolean;
  onCheck: (on: boolean) => void;
  expanded: boolean;
  onExpand: () => void;
  mayAvailability: boolean;
  onAvailability: (a: Availability, untilSwitchedBack?: boolean) => void;
  onPrice: (text: string) => void;
  onReset: () => void;
  onActive: (active: boolean) => void;
  onOptionPrice: (optionId: string, text: string) => void;
  onOptionAvailability: (o: { id: string; name: { en: string } }, a: Availability) => void;
}) {
  const { can } = useSession();
  const ask = useConfirm();
  const sizeGroup = p.optionGroups.find((g) => g.kind === "size" && g.options.length);
  const hasOptions = p.optionGroups.some((g) => g.options.length);
  const optionOverrides = Object.keys(p.optionPriceOverrides ?? {}).length;
  const optionsOut = Object.keys(p.optionAvailability ?? {}).length;
  const masterLabel = sizeGroup ? `from ${money(Math.min(...sizeGroup.options.map((o) => o.price)))}` : money(p.price);
  const state: Availability = (p.availability ?? "available") as Availability;
  // Availability has its own column, so the status column only adds what that one does not say.
  const status = !p.active ? null : hasPriceOverride(p) ? "override" : undefined;

  return (
    <>
      <tr className={`item${checked ? " picked" : ""}${!p.active ? " off" : ""}`}>
        <td className="c-check">
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`Select ${p.name.en}`} />
        </td>
        <td className="c-item">
          <div className="item-cell">
            <span className="item-line">
              <span className="item-name static">{p.name.en || p.name.ar}</span>
            </span>
            <span className="item-ar" dir="rtl" lang="ar">
              {p.name.ar}
            </span>
          </div>
        </td>
        <td className="num c-master muted">{masterLabel}</td>
        <td className="c-branch">
          {!p.active ? (
            <span className="faint">—</span>
          ) : sizeGroup ? (
            <button className="link quiet" onClick={onExpand} aria-expanded={expanded}>
              {optionOverrides ? `${optionOverrides} size ${optionOverrides === 1 ? "price" : "prices"} overridden` : "Sizes inherited"}
            </button>
          ) : (
            <span className="price-cell">
              {can("branch.price.edit") ? (
                <input
                  className={`num-input price-field${p.priceOverride !== null ? " overridden" : ""}`}
                  inputMode="decimal"
                  placeholder={toPounds(p.price) || "Price"}
                  defaultValue={toPounds(p.priceOverride)}
                  key={`${p.id}:${p.priceOverride}`}
                  onBlur={(e) => onPrice(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                  aria-label={`${branchName} price for ${p.name.en}. Leave empty to use the master price`}
                />
              ) : (
                <strong>{money(p.priceOverride ?? p.price)}</strong>
              )}
              {p.priceOverride !== null ? (
                <span className="price-note">
                  <span className="ovr">Override</span>
                  {can("branch.price.edit") && (
                    <button className="link" onClick={onReset}>
                      Reset to master
                    </button>
                  )}
                </span>
              ) : (
                <span className="price-note muted">Inherited</span>
              )}
            </span>
          )}
          {p.active && offer && <OfferNote offer={offer} />}
        </td>
        <td className="c-availability">
          {!p.active ? (
            can("branch.assign") ? (
              <button className="link" onClick={() => onActive(true)}>
                Sell here
              </button>
            ) : (
              <span className="muted">Not sold here</span>
            )
          ) : mayAvailability ? (
            <>
              {/* With a mouse the switch shows on hover or focus; on touch screens it is always there. */}
              <span className={`avail-text avail-${state}`} title={state === "sold_out" && p.soldOutUntil ? `Back by itself ${dateTime(p.soldOutUntil)}` : undefined}>
                {state === "sold_out" && p.soldOutUntil ? "Sold out today" : AVAIL_LABEL[state]}
              </span>
              <div className="segmented small-seg avail-switch" role="group" aria-label={`Availability of ${p.name.en}`}>
                {(["available", "sold_out", "hidden"] as const).map((a) => (
                  <button key={a} className={state === a ? "on" : ""} aria-pressed={state === a} onClick={() => state !== a && onAvailability(a)}>
                    {AVAIL_LABEL[a]}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <span>{AVAIL_LABEL[state]}</span>
          )}
        </td>
        <td className="c-status">
          {status === null ? <span className="status status-off"><span className="mark" aria-hidden />Not sold here</span> : status && <StatusMark status={status} />}
          <UnpublishedTag productId={p.id} />
          {optionsOut > 0 && <span className="issue quiet">{optionsOut} {optionsOut === 1 ? "modifier" : "modifiers"} unavailable</span>}
        </td>
        <td className="c-more">
          <Popover label={<Glyph name="more" />} title={`Actions for ${p.name.en}`} className="ghost icon row-more" align="end">
            {(close) => (
              <div role="menu">
                {p.active && hasOptions && (can("branch.price.edit") || mayAvailability) && (
                  <MenuItem onClick={() => { close(); onExpand(); }}>{expanded ? "Hide modifiers" : "Modifier prices and availability"}</MenuItem>
                )}
                {p.active && mayAvailability && state === "sold_out" && p.soldOutUntil && (
                  <MenuItem onClick={() => { close(); onAvailability("sold_out", true); }} hint="won't come back at 5 am">Keep sold out until switched back</MenuItem>
                )}
                {p.active && mayAvailability && state !== "sold_out" && (
                  <MenuItem onClick={() => { close(); onAvailability("sold_out", true); }} hint="no 5 am reset">Sold out until switched back</MenuItem>
                )}
                {p.active && p.priceOverride !== null && can("branch.price.edit") && <MenuItem onClick={() => { close(); onReset(); }} hint={`master ${money(p.price)}`}>Reset to master price</MenuItem>}
                {!p.active && can("branch.assign") && <MenuItem onClick={() => { close(); onActive(true); }}>Sell at {branchName}</MenuItem>}
                {p.active && can("branch.assign") && (
                  <>
                    <div className="menu-sep" />
                    <MenuItem danger onClick={async () => { close(); if (await ask({ title: `Stop selling "${p.name.en}" at ${branchName}?`, body: "It leaves this branch's menu on its next publish. The master item is unchanged.", confirmLabel: "Stop selling", danger: true })) onActive(false); }}>
                      Stop selling at {branchName}…
                    </MenuItem>
                  </>
                )}
                {!can("branch.assign") && !can("branch.price.edit") && !mayAvailability && <p className="muted menu-empty">Nothing you can change here.</p>}
              </div>
            )}
          </Popover>
        </td>
      </tr>
      {expanded && p.active && hasOptions && (
        <tr className="option-rows">
          <td />
          <td colSpan={6}>
            <table className="ledger option-ledger">
              <tbody>
                {p.optionGroups.flatMap((g) =>
                  g.options.map((o) => {
                    const s: Availability = (p.optionAvailability?.[o.id] ?? "available") as Availability;
                    const ov = p.optionPriceOverrides?.[o.id];
                    return (
                      <tr key={o.id}>
                        <td>
                          <small className="muted">{g.name.en} · </small>
                          {o.name.en}
                        </td>
                        <td className="num muted">{money(o.price)}</td>
                        <td>
                          {can("branch.price.edit") ? (
                            <span className="price-cell">
                              <input
                                className={`num-input price-field${ov !== undefined ? " overridden" : ""}`}
                                inputMode="decimal"
                                placeholder={toPounds(o.price)}
                                defaultValue={toPounds(ov)}
                                key={`${o.id}:${ov ?? ""}`}
                                onBlur={(e) => onOptionPrice(o.id, e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                                aria-label={`${branchName} price for ${g.name.en} ${o.name.en}`}
                              />
                              {ov !== undefined ? (
                                <span className="price-note">
                                  <span className="ovr">Override</span>
                                  <button className="link" onClick={() => onOptionPrice(o.id, "")}>
                                    Reset
                                  </button>
                                </span>
                              ) : (
                                <span className="price-note muted">Inherited</span>
                              )}
                            </span>
                          ) : (
                            money(ov ?? o.price)
                          )}
                        </td>
                        <td>
                          {mayAvailability ? (
                            <div className="segmented small-seg" role="group" aria-label={`Availability of ${o.name.en}`}>
                              {(["available", "sold_out", "hidden"] as const).map((a) => (
                                <button key={a} className={s === a ? "on" : ""} aria-pressed={s === a} onClick={() => s !== a && onOptionAvailability(o, a)}>
                                  {AVAIL_LABEL[a]}
                                </button>
                              ))}
                            </div>
                          ) : (
                            AVAIL_LABEL[s]
                          )}
                        </td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
            <small className="muted">A sold-out modifier stays on the menu greyed out; a hidden one is left off.</small>
          </td>
        </tr>
      )}
    </>
  );
}

/** A running promotion, set apart from overrides by its own label and shape, not colour alone. */
function OfferNote({ offer }: { offer: Offer }) {
  return (
    <span className="offer-note" title={`${offer.names.join(", ")}${offer.was != null ? `: was ${money(offer.was)}` : ""}`}>
      <span className="offer-mark" aria-hidden>%</span>
      Offer{offer.price != null && <> · guests pay {money(offer.price)}</>}
    </span>
  );
}
