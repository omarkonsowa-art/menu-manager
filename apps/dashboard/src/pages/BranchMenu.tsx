import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { cheapestPrice } from "@menu/core";
import { SAVED_EVENT, api, get, type BranchProduct, type Catalog, type DraftPreview, type Promotion } from "../api";
import { PendingItemsProvider, UnpublishedTag, usePendingItems } from "../UnpublishedChanges";
import { useConfirm } from "../Confirm";
import { Glyph, useOrg } from "../Shell";
import { useSession } from "../session";
import { Loading, MenuItem, Notice, Popover, dateTime, money, parsePounds, toPounds, useLoad, useStored } from "../ui";
import { MATCH_LABELS, matchedField, normalize } from "../catalogModel";
import { SectionJump } from "../SectionFind";
import { branchCounts, hasPriceOverride, lname } from "../branchModel";
import { mainName, nm, OtherName, t, tn, tr, tx, useLang } from "../i18n";
import { StatusMark } from "./Catalog";

type Filter = "all" | "overridden" | "inherited" | "offer" | "sold_out" | "hidden" | "off";

/** A promotion running on an item right now, from the draft preview. */
interface Offer {
  price: number | null;
  was: number | null;
  names: string[];
}

/** Labels shown through t(). */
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
  const { lang } = useLang();
  // Offers apply on top of the branch price; the draft preview has them worked out for right now.
  const offers = useLoad(async () => {
    if (!branch) return new Map<string, Offer>();
    const [preview, list] = await Promise.all([get<DraftPreview>(`/branches/${branch.id}/preview`), get<Promotion[]>(`/brands/${branch.brandId}/promotions?branchId=${branch.id}`)]);
    const names = new Map(list.map((x) => [x.id, nm(x)]));
    const out = new Map<string, Offer>();
    for (const [id, v] of Object.entries(preview.view?.prices ?? {}))
      if (v.promotionIds.length) out.set(id, { price: v.displayPrice, was: v.wasPrice, names: v.promotionIds.map((x) => names.get(x) || t("An offer")) });
    return out;
    // The offer names are in the language on screen.
  }, [branch?.id, branch?.brandId, lang]);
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
  // Kept for this tab, so a search survives going to Preview & Publish and back.
  const [query, setQuery] = useStored(`menu-manager:branch-query:${branchId}`, "", "session");
  const [filter, setFilter] = useStored<Filter>(`menu-manager:branch-filter:${branchId}`, "all", "session");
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
  const fail = (e: unknown) => setToast({ kind: "error", text: e instanceof Error ? tr(e.message) : String(e) });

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

  /**
   * Items under the first section they appear in, so each item is listed (and edited) once. `elsewhere`
   * counts the section's items already listed under an earlier one: the guest menu shows them here too.
   */
  const groups = useMemo(() => {
    if (!data) return [];
    const seen = new Set<string>();
    const out: { id: string; name: { en: string; ar: string }; ids: string[]; total: number; elsewhere?: number }[] = [];
    for (const c of catalog.data?.categories ?? []) {
      const sold = c.productIds.filter((id) => data.some((p) => p.id === id));
      const ids = sold.filter((id) => !seen.has(id));
      const elsewhere = sold.length - ids.length;
      ids.forEach((id) => seen.add(id));
      if (ids.length || elsewhere) out.push({ id: c.id, name: c.name, ids: ids.filter((id) => visible.has(id)), total: ids.length, elsewhere });
    }
    const rest = data.filter((p) => !seen.has(p.id)).map((p) => p.id);
    if (rest.length) out.push({ id: OTHER, name: { en: catalog.data ? "Not in any section" : "Items", ar: "" }, ids: rest.filter((id) => visible.has(id)), total: rest.length });
    return out;
  }, [data, catalog.data, visible]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading what={t("the branch items")} />;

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

  /** Open a section and bring it into view. */
  const jumpTo = (id: string) => {
    if (!isOpen(id)) toggleOpen(id);
    // Land the heading just under the sticky search and filter bar.
    requestAnimationFrame(() => {
      const row = document.querySelector(`#section-${CSS.escape(id)} .group-row`);
      if (!row) return;
      const bar = document.querySelector(".filters")?.getBoundingClientRect().bottom ?? 0;
      window.scrollTo({ top: window.scrollY + row.getBoundingClientRect().top - bar - 8, behavior: "smooth" });
    });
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
      const name = lname(p.name);
      if (availability === "sold_out" && untilSwitchedBack)
        return live ? t("\"{name}\" is sold out until you switch it back. Guests see it now.", { name }) : t("\"{name}\" is sold out until you switch it back in the draft. It goes live at the next publish.", { name });
      if (availability === "sold_out")
        return live ? t("\"{name}\" is sold out for today (back at 5 am). Guests see it now.", { name }) : t("\"{name}\" is sold out for today (back at 5 am) in the draft. It goes live at the next publish.", { name });
      if (availability === "hidden") return live ? t("\"{name}\" is hidden. Guests see it now.", { name }) : t("\"{name}\" is hidden in the draft. It goes live at the next publish.", { name });
      return live ? t("\"{name}\" is available again. Guests see it now.", { name }) : t("\"{name}\" is available again in the draft. It goes live at the next publish.", { name });
    });

  const setOverride = async (p: BranchProduct, text: string) => {
    const price = parsePounds(text);
    if (price === undefined) return fail(new Error(t("Type the price as a number, for example 270 or 270.50.")));
    // Typing the master price is the same as using it.
    const next = price === p.price ? null : price;
    if (next === p.priceOverride) return;
    await update(p, { priceOverride: next }, () => (next === null ? t("\"{name}\" uses the master price again in the draft.", { name: lname(p.name) }) : t("\"{name}\" costs {price} at {branch} in the draft. Publish to show it.", { name: lname(p.name), price: money(next), branch: nm(branch) })));
  };

  const setOptionOverride = async (p: BranchProduct, optionId: string, text: string) => {
    const price = parsePounds(text);
    if (price === undefined) return fail(new Error(t("Type the price as a number, for example 270 or 270.50.")));
    if (price === (p.optionPriceOverrides[optionId] ?? null)) return;
    try {
      await api("PUT", `/branches/${branchId}/options/${optionId}/price`, { price });
      const next = { ...p.optionPriceOverrides };
      if (price === null) delete next[optionId];
      else next[optionId] = price;
      patch(p.id, { optionPriceOverrides: next });
      say(price === null ? t("Modifier uses the master price again in the draft.") : t("Modifier price saved to the draft. Publish to show it."));
    } catch (e) {
      fail(e);
    }
  };

  const setOptionAvailability = async (p: BranchProduct, o: { id: string; name: { en: string; ar?: string } }, availability: Availability) => {
    try {
      const res = await api<{ publishedAvailability: string | null }>("PUT", `/branches/${branchId}/options/${o.id}/availability`, { availability });
      const next = { ...p.optionAvailability };
      if (availability === "available") delete next[o.id];
      else next[o.id] = availability;
      patch(p.id, { optionAvailability: next });
      const name = `${lname(p.name)}${lang === "ar" ? "، " : ", "}${lname(o.name)}`;
      const live = !!res.publishedAvailability;
      say(
        availability === "sold_out"
          ? live ? t("\"{name}\" is marked sold out. Guests see it now.", { name }) : t("\"{name}\" is marked sold out in the draft.", { name })
          : availability === "hidden"
            ? live ? t("\"{name}\" is hidden. Guests see it now.", { name }) : t("\"{name}\" is hidden in the draft.", { name })
            : live ? t("\"{name}\" is available again. Guests see it now.", { name }) : t("\"{name}\" is available again in the draft.", { name }),
      );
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
          <h1>{t("Items & Availability")}</h1>
          <p className="scope-counts">
            <span>{tx("{count} sold here", { count: <strong>{counts.sold}</strong> })}</span>
            <button className="link quiet" onClick={() => setFilter("inherited")}>
              {tx("{count} inherited", { count: <strong>{counts.inherited}</strong> })}
            </button>
            <button className="link quiet" onClick={() => setFilter("overridden")}>
              {tx("{count} overridden", { count: <strong>{counts.overridden}</strong> })}
            </button>
            <button className="link quiet" onClick={() => setFilter(counts.unavailable && data.some((p) => p.availability === "sold_out") ? "sold_out" : "hidden")}>
              {tx("{count} unavailable", { count: <strong>{counts.unavailable}</strong> })}
            </button>
            <button className="link quiet" onClick={() => setFilter("off")}>
              {tx("{count} not sold here", { count: <strong>{counts.notSold}</strong> })}
            </button>
          </p>
        </div>
        <div className="head-actions">
          <Link className="button primary" to={`/branches/${branchId}/publish`}>
            {t("Preview & Publish")}
          </Link>
        </div>
      </div>
      <p className="muted small help-line">
        {can("availability.publish")
          ? t("Prices left empty use the master price. Sold out and hidden changes go live immediately; price and menu changes wait for Preview & Publish.")
          : t("Prices left empty use the master price. Price and menu changes wait for Preview & Publish.")}
      </p>

      <div className="filters">
        <div className="filter-row">
          <input type="search" className="search" placeholder={t("Search items · English or عربي")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("Search items")} />
          <div className="segmented" role="group" aria-label={t("Show")}>
            {FILTERS.map((f) => (
              <button key={f.key} className={filter === f.key ? "on" : ""} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {t(f.label)}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <div className="segmented density" role="group" aria-label={t("Row density")}>
            {(["comfortable", "compact"] as const).map((d) => (
              <button key={d} className={density === d ? "on" : ""} aria-pressed={density === d} onClick={() => setDensity(d)}>
                {d === "comfortable" ? t("Comfortable") : t("Compact")}
              </button>
            ))}
          </div>
        </div>
        <div className="filter-row secondary">
          <span className="muted small">{tn(visible.size, "{n} item shown", "{n} items shown")}</span>
          <span className="spacer" />
          {shownGroups.length > 5 && (
            <Popover label={<>{t("Jump to section")}<Glyph name="chevron" /></>} className="link quiet" panelClass="filter-panel" align="end">
              {(close) => (
                <SectionJump
                  sections={shownGroups.map((g) => ({ id: g.id, name: g.id === OTHER ? { en: t(g.name.en), ar: t(g.name.en) } : g.name, count: g.ids.length }))}
                  onPick={(id) => {
                    close();
                    jumpTo(id);
                  }}
                />
              )}
            </Popover>
          )}
          <button className="link quiet" onClick={() => setAll(!allOpen)}>
            {allOpen ? t("Collapse all sections") : t("Expand all sections")}
          </button>
        </div>
      </div>

      {shownGroups.length === 0 && <p className="muted empty">{t("No items match.")}</p>}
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
              <th aria-label={t("Select")} />
              <th>{t("Item")}</th>
              <th className="num">{t("Master")}</th>
              <th>
                {t("{branch} price", { branch: nm(branch) })} <small className="th-note">{t("Requires publishing")}</small>
              </th>
              <th>
                {t("Availability")} {can("availability.publish") && <small className="th-note">{t("Goes live immediately")}</small>}
              </th>
              <th>{t("Status")}</th>
              <th aria-label={t("Actions")} />
            </tr>
          </thead>
          {shownGroups.map((g) => {
            const picked = g.ids.filter((id) => selected.includes(id));
            const all = g.ids.length > 0 && picked.length === g.ids.length;
            // The catch-all group has an English name only; it is shown through t().
            const title = g.id === OTHER ? t(g.name.en) : mainName(g.name.en, g.name.ar);
            return (
              <tbody key={g.id} id={`section-${g.id}`} className={`group${isOpen(g.id) ? " open" : ""}`}>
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
                        aria-label={t("Select every shown item in {section}", { section: g.id === OTHER ? title : lname(g.name) })}
                      />
                    )}
                  </td>
                  <td colSpan={6}>
                    <button className="group-toggle" onClick={() => toggleOpen(g.id)} aria-expanded={isOpen(g.id)}>
                      <Glyph name={isOpen(g.id) ? "caret-down" : "caret-right"} />
                      <span className="group-title">{title}</span>
                      <span className="group-count">{filtering && g.ids.length !== g.total ? t("{shown} of {total}", { shown: g.ids.length, total: g.total }) : g.total}</span>
                      {!!g.elsewhere && (
                        <small className="muted" title={t("The guest menu shows this section with {n} items: some are also in other sections, and are listed here only once.", { n: g.total + g.elsewhere })}>
                          {tn(g.elsewhere, "+{n} listed in an earlier section", "+{n} listed in earlier sections")}
                        </small>
                      )}
                      {g.id !== OTHER && <OtherName en={g.name.en} ar={g.name.ar} className="group-ar" />}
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
                        query={query}
                        offer={offers.data?.get(id)}
                        branchName={branch ? nm(branch) : t("this branch")}
                        checked={selected.includes(id)}
                        onCheck={(on) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)))}
                        expanded={open === id}
                        onExpand={() => setOpen(open === id ? null : id)}
                        mayAvailability={mayAvailability}
                        onAvailability={(a, keep) => void setAvailability(p, a, keep)}
                        onPrice={(t) => void setOverride(p, t)}
                        onReset={() => void update(p, { priceOverride: null }, () => t("\"{name}\" uses the master price again in the draft.", { name: lname(p.name) }))}
                        onActive={(active) => void update(p, { active }, () => (active ? t("\"{name}\" added to {branch}'s draft menu.", { name: lname(p.name), branch: nm(branch) }) : t("\"{name}\" taken off {branch}'s draft menu. Master data is unchanged.", { name: lname(p.name), branch: nm(branch) })))}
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
        <div className="bulk-bar" role="region" aria-label={t("Bulk actions")}>
          <strong>{t("{n} selected", { n })}</strong>
          <span className="bulk-actions">
            {can("branch.price.edit") && <button onClick={() => void bulk({ priceOverride: null }, tn(n, "{n} item uses the master price again in the draft.", "{n} items use the master price again in the draft."))}>{t("Reset to master price")}</button>}
            {mayAvailability && <button title={t("Back at 5 am")} onClick={() => void bulk({ availability: "sold_out", forToday: true }, tn(n, "Marked {n} sold out for today. It comes back at 5 am.", "Marked {n} sold out for today. They come back at 5 am."))}>{t("Sold out today")}</button>}
            {mayAvailability && <button onClick={() => void bulk({ availability: "available" }, tn(n, "Made {n} available.", "Made {n} available."))}>{t("Available")}</button>}
            {mayAvailability && <button onClick={() => void bulk({ availability: "hidden" }, tn(n, "Hid {n}.", "Hid {n}."))}>{t("Hide")}</button>}
            {can("branch.assign") && <button onClick={() => void bulk({ active: true }, tn(n, "{n} on {branch}'s draft menu.", "{n} on {branch}'s draft menu.", { branch: nm(branch) }))}>{t("Sell here")}</button>}
            {can("branch.assign") && (
              <button
                className="ghost danger"
                onClick={async () => {
                  if (await ask({ title: tn(n, "Stop selling {n} item at {branch}?", "Stop selling {n} items at {branch}?", { branch: nm(branch) }), body: t("They leave this branch's menu on its next publish. The master catalog is unchanged."), confirmLabel: t("Stop selling"), danger: true })) await bulk({ active: false }, tn(n, "Took {n} off {branch}'s draft menu.", "Took {n} off {branch}'s draft menu.", { branch: nm(branch) }));
                }}
              >
                {t("Stop selling")}
              </button>
            )}
          </span>
          <span className="spacer" />
          <button className="ghost" onClick={() => setSelected([])}>
            {t("Clear selection")}
          </button>
        </div>
      )}

      {toast && (
        <div className={`toast toast-${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          <button className="ghost icon" onClick={() => setToast(null)} aria-label={t("Dismiss")}>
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
  query,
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
  /** The search, so the row can say it matched the description when the name didn't. */
  query: string;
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
  onOptionAvailability: (o: { id: string; name: { en: string; ar?: string } }, a: Availability) => void;
}) {
  const { can } = useSession();
  const ask = useConfirm();
  const hit = matchedField(p, query);
  const sizeGroup = p.optionGroups.find((g) => g.kind === "size" && g.options.length);
  const hasOptions = p.optionGroups.some((g) => g.options.length);
  const optionOverrides = Object.keys(p.optionPriceOverrides ?? {}).length;
  const optionsOut = Object.keys(p.optionAvailability ?? {}).length;
  const card = cheapestPrice(p.price, p.optionGroups);
  const masterLabel = card.from ? t("from {price}", { price: money(card.price) }) : money(card.price);
  const state: Availability = (p.availability ?? "available") as Availability;
  // Availability has its own column, so the status column only adds what that one does not say.
  const status = !p.active ? null : hasPriceOverride(p) ? "override" : undefined;

  return (
    <>
      <tr className={`item${checked ? " picked" : ""}${!p.active ? " off" : ""}`}>
        <td className="c-check">
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={t("Select {name}", { name: lname(p.name) })} />
        </td>
        <td className="c-item">
          <div className="item-cell">
            <span className="item-line">
              <span className="item-name static">{mainName(p.name.en, p.name.ar)}</span>
            </span>
            <OtherName en={p.name.en} ar={p.name.ar} className="item-ar" />
            {hit && <small className="match-note">{t(MATCH_LABELS[hit.field], { value: hit.value ?? "" })}</small>}
          </div>
        </td>
        <td className="num c-master muted" data-label={t("Master")}>{masterLabel}</td>
        <td className="c-branch">
          {!p.active ? (
            <span className="faint">—</span>
          ) : sizeGroup ? (
            <button className="link quiet" onClick={onExpand} aria-expanded={expanded}>
              {optionOverrides ? tn(optionOverrides, "{n} size price overridden", "{n} size prices overridden") : t("Sizes inherited")}
            </button>
          ) : (
            <span className="price-cell">
              {can("branch.price.edit") ? (
                <input
                  className={`num-input price-field${p.priceOverride !== null ? " overridden" : ""}`}
                  inputMode="decimal"
                  placeholder={toPounds(p.price) || t("Price")}
                  defaultValue={toPounds(p.priceOverride)}
                  key={`${p.id}:${p.priceOverride}`}
                  onBlur={(e) => onPrice(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                  aria-label={t("{branch} price for {name}. Leave empty to use the master price", { branch: branchName, name: lname(p.name) })}
                />
              ) : (
                <strong>{money(p.priceOverride ?? p.price)}</strong>
              )}
              {p.priceOverride !== null ? (
                <span className="price-note">
                  <span className="ovr">{t("Override")}</span>
                  {can("branch.price.edit") && (
                    <button className="link" onClick={onReset}>
                      {t("Reset to master")}
                    </button>
                  )}
                </span>
              ) : (
                <span className="price-note muted">{t("Inherited")}</span>
              )}
            </span>
          )}
          {p.active && offer && <OfferNote offer={offer} />}
        </td>
        <td className="c-availability">
          {!p.active ? (
            can("branch.assign") ? (
              <button className="link" onClick={() => onActive(true)}>
                {t("Sell here")}
              </button>
            ) : (
              <span className="muted">{t("Not sold here")}</span>
            )
          ) : mayAvailability ? (
            <>
              {/* With a mouse the switch shows on hover or focus; on touch screens it is always there. */}
              <span className={`avail-text avail-${state}`} title={state === "sold_out" && p.soldOutUntil ? t("Back by itself {time}", { time: dateTime(p.soldOutUntil) }) : undefined}>
                {state === "sold_out" && p.soldOutUntil ? t("Sold out today") : t(AVAIL_LABEL[state])}
              </span>
              <div className="segmented small-seg avail-switch" role="group" aria-label={t("Availability of {name}", { name: lname(p.name) })}>
                {(["available", "sold_out", "hidden"] as const).map((a) => (
                  <button key={a} className={state === a ? "on" : ""} aria-pressed={state === a} onClick={() => state !== a && onAvailability(a)}>
                    {t(AVAIL_LABEL[a])}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <span>{t(AVAIL_LABEL[state])}</span>
          )}
        </td>
        <td className="c-status">
          {status === null ? <span className="status status-off"><span className="mark" aria-hidden />{t("Not sold here")}</span> : status && <StatusMark status={status} />}
          <UnpublishedTag productId={p.id} />
          {optionsOut > 0 && <span className="issue quiet">{tn(optionsOut, "{n} modifier unavailable", "{n} modifiers unavailable")}</span>}
        </td>
        <td className="c-more">
          <Popover label={<Glyph name="more" />} title={t("Actions for {name}", { name: lname(p.name) })} className="ghost icon row-more" align="end">
            {(close) => (
              <div role="menu">
                {p.active && hasOptions && (can("branch.price.edit") || mayAvailability) && (
                  <MenuItem onClick={() => { close(); onExpand(); }}>{expanded ? t("Hide modifiers") : t("Modifier prices and availability")}</MenuItem>
                )}
                {p.active && mayAvailability && state === "sold_out" && p.soldOutUntil && (
                  <MenuItem onClick={() => { close(); onAvailability("sold_out", true); }} hint={t("won't come back at 5 am")}>{t("Keep sold out until switched back")}</MenuItem>
                )}
                {p.active && mayAvailability && state !== "sold_out" && (
                  <MenuItem onClick={() => { close(); onAvailability("sold_out", true); }} hint={t("no 5 am reset")}>{t("Sold out until switched back")}</MenuItem>
                )}
                {p.active && p.priceOverride !== null && can("branch.price.edit") && <MenuItem onClick={() => { close(); onReset(); }} hint={t("master {price}", { price: money(p.price) })}>{t("Reset to master price")}</MenuItem>}
                {!p.active && can("branch.assign") && <MenuItem onClick={() => { close(); onActive(true); }}>{t("Sell at {branch}", { branch: branchName })}</MenuItem>}
                {p.active && can("branch.assign") && (
                  <>
                    <div className="menu-sep" />
                    <MenuItem danger onClick={async () => { close(); if (await ask({ title: t("Stop selling \"{name}\" at {branch}?", { name: lname(p.name), branch: branchName }), body: t("It leaves this branch's menu on its next publish. The master item is unchanged."), confirmLabel: t("Stop selling"), danger: true })) onActive(false); }}>
                      {t("Stop selling at {branch}…", { branch: branchName })}
                    </MenuItem>
                  </>
                )}
                {!can("branch.assign") && !can("branch.price.edit") && !mayAvailability && <p className="muted menu-empty">{t("Nothing you can change here.")}</p>}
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
                          <small className="muted">{lname(g.name)} · </small>
                          {lname(o.name)}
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
                                aria-label={t("{branch} price for {name}", { branch: branchName, name: `${lname(g.name)} ${lname(o.name)}` })}
                              />
                              {ov !== undefined ? (
                                <span className="price-note">
                                  <span className="ovr">{t("Override")}</span>
                                  <button className="link" onClick={() => onOptionPrice(o.id, "")}>
                                    {t("Reset")}
                                  </button>
                                </span>
                              ) : (
                                <span className="price-note muted">{t("Inherited")}</span>
                              )}
                            </span>
                          ) : (
                            money(ov ?? o.price)
                          )}
                        </td>
                        <td>
                          {mayAvailability ? (
                            <div className="segmented small-seg" role="group" aria-label={t("Availability of {name}", { name: lname(o.name) })}>
                              {(["available", "sold_out", "hidden"] as const).map((a) => (
                                <button key={a} className={s === a ? "on" : ""} aria-pressed={s === a} onClick={() => s !== a && onOptionAvailability(o, a)}>
                                  {t(AVAIL_LABEL[a])}
                                </button>
                              ))}
                            </div>
                          ) : (
                            t(AVAIL_LABEL[s])
                          )}
                        </td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
            <small className="muted">{t("A sold-out modifier stays on the menu greyed out; a hidden one is left off.")}</small>
          </td>
        </tr>
      )}
    </>
  );
}

/** A running promotion, set apart from overrides by its own label and shape, not colour alone. */
function OfferNote({ offer }: { offer: Offer }) {
  return (
    <span className="offer-note" title={offer.was != null ? t("{names}: was {price}", { names: offer.names.join(", "), price: money(offer.was) }) : offer.names.join(", ")}>
      <span className="offer-mark" aria-hidden>%</span>
      {offer.price != null ? t("Offer · guests pay {price}", { price: money(offer.price) }) : t("Offer")}
    </span>
  );
}
