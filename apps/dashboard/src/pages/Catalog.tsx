import { createContext, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { api, get, type EditorCatalog, type EditorProduct } from "../api";
import { Glyph, useOrg } from "../Shell";
import { PendingItemsProvider, UnpublishedTag, usePendingItems } from "../UnpublishedChanges";
import { useConfirm } from "../Confirm";
import { useSession } from "../session";
import { scheduleText } from "../schedule";
import { Loading, MenuItem, Notice, Popover, money, useLoad, useStored } from "../ui";
import {
  BUILT_IN_VIEWS,
  ISSUE_FILTER_LABELS,
  ISSUE_LABELS,
  MATCH_LABELS,
  NO_FILTERS,
  STATUS_LABELS,
  basePrice,
  buildRows,
  isFiltered,
  matchedField,
  matches,
  needsAttention,
  tagKeys,
  tagLabel,
  type Filters,
  type Issue,
  type IssueFilter,
  type Row,
  type SavedView,
  type Status,
} from "../catalogModel";
import { AddItem, Archived, SectionForm, SectionsDialog, liveCatalog, nameOf, type Section } from "./CatalogEditor";
import { ItemDrawer } from "./ItemDrawer";
import { BulkBar } from "./CatalogBulk";
import { DishOptions } from "./DishOptions";
import { DishHoursDialog } from "./DishHours";
import { lang, mainName, nm, OtherName, t, tn, tx } from "../i18n";
import { useSectionFind } from "../SectionFind";

type Density = "comfortable" | "compact";
type Dialogs =
  | { kind: "add" }
  | { kind: "add-section" }
  | { kind: "rename"; section: Section }
  | { kind: "sections"; product: EditorProduct }
  | { kind: "modifiers"; product: EditorProduct }
  | { kind: "schedule"; product: EditorProduct }
  | null;

/** "3 missing Arabic": the count in front of each issue on the health line. */
const ISSUE_COUNT: Record<Issue, string> = {
  missing_ar: "{n} missing Arabic",
  missing_en: "{n} missing English",
  missing_desc: "{n} no description",
  missing_photo: "{n} no photo",
  missing_price: "{n} no price",
  unplaced: "{n} not in any section",
};

const TAGS = ["new", "bestseller", "spicy", "vegetarian", "vegan"];
const UNPLACED = "__unplaced";

/**
 * The brand's Master Catalog: every item once, grouped by menu section, with the defaults every
 * branch inherits. Rows stay quiet; editing happens in the drawer, bulk changes in the bar that
 * appears when items are ticked, and ordering in Arrange mode.
 */
export function Catalog() {
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const ask = useConfirm();
  const pendingItems = usePendingItems(branches.filter((b) => b.brandId === brandId).map((b) => b.id));
  const { can } = useSession();
  const { data: all, error, reload } = useLoad(() => get<EditorCatalog>(`/brands/${brandId}/catalog/editor`), [brandId]);
  const live = useMemo(() => all && liveCatalog(all), [all]);
  const rows = useMemo(() => (all ? buildRows(all) : new Map<string, Row>()), [all]);
  const products = useMemo(() => new Map((all?.products ?? []).map((p) => [p.id, p])), [all]);

  // Kept for this tab, so the search is still there after opening another page and coming back.
  const [query, setQuery] = useStored(`menu-manager:catalog-query:${brandId}`, "", "session");
  const [filters, setFilters] = useStored<Filters>(`menu-manager:catalog-filters:${brandId}`, NO_FILTERS, "session");
  const [density, setDensity] = useStored<Density>("menu-manager:catalog-density", "comfortable");
  const [expanded, setExpanded] = useStored<string[] | null>(`menu-manager:catalog-open:${brandId}`, null);
  const [savedViews, setSavedViews] = useStored<SavedView[]>(`menu-manager:catalog-views:${brandId}`, []);
  const [selected, setSelected] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [arranging, setArranging] = useState(false);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [toast, setToast] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);
  // Moving to another brand starts clean. The search and filters are kept per brand, so they follow by themselves.
  useEffect(() => {
    setSelected([]);
    setOpenId(null);
  }, [brandId]);

  /** Reload first, so the message never shows next to the catalog as it was before the change. */
  const changed = async (msg?: string) => {
    await reload();
    if (msg) setToast({ kind: "success", text: msg });
  };
  const failed = (e: unknown) => setToast({ kind: "error", text: e instanceof Error ? e.message : String(e) });

  const filtering = !!query.trim() || isFiltered(filters);
  const groups = useMemo(() => {
    if (!live) return [];
    const placed = new Set(live.categories.flatMap((c) => c.productIds));
    const visible = (id: string) => {
      const r = rows.get(id);
      return !!r && matches(r, filters, query);
    };
    const out = live.categories
      .filter((c) => !filters.sections.length || filters.sections.includes(c.id))
      .map((c) => ({ section: c as Section | null, id: c.id, total: c.productIds.length, items: c.productIds.filter(visible) }));
    const unplaced = live.products.map((p) => p.id).filter((id) => !placed.has(id) && visible(id));
    if (unplaced.length) out.push({ section: null, id: UNPLACED, total: unplaced.length, items: unplaced });
    return filtering ? out.filter((g) => g.items.length) : out;
  }, [live, rows, filters, query, filtering]);
  const shownIds = useMemo(() => [...new Set(groups.flatMap((g) => g.items))], [groups]);
  const archivedRows = useMemo(() => [...rows.values()].filter((r) => r.status === "archived" && (!filters.status.length || filters.status.includes("archived")) && matches(r, { ...filters, status: ["archived"] }, query)), [rows, filters, query]);

  // While searching or filtering, every section with a match is open unless closed by hand.
  const [closedWhileFiltering, setClosedWhileFiltering] = useState<string[]>([]);
  useEffect(() => setClosedWhileFiltering([]), [query, filters]);
  const openSet = new Set(expanded ?? (live?.categories[0] ? [live.categories[0].id] : []));
  const isOpen = (id: string) => (id === UNPLACED ? !closedWhileFiltering.includes(id) : filtering ? !closedWhileFiltering.includes(id) : openSet.has(id));
  const toggleOpen = (id: string) => {
    if (filtering || id === UNPLACED) setClosedWhileFiltering((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
    else setExpanded(openSet.has(id) ? [...openSet].filter((x) => x !== id) : [...openSet, id]);
  };
  const allOpen = groups.every((g) => isOpen(g.id));
  const setAll = (open: boolean) => {
    if (filtering) setClosedWhileFiltering(open ? [] : groups.map((g) => g.id));
    else setExpanded(open ? groups.map((g) => g.id) : []);
  };

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!all || !live) return <Loading what={t("the catalog")} />;

  const liveRows = live.products.map((p) => rows.get(p.id)!).filter(Boolean);
  const issueCount = (i: Issue) => liveRows.filter((r) => r.issues.includes(i)).length;
  const attention = liveRows.filter((r) => needsAttention(r.issues)).length;
  const health = liveRows.length ? Math.round(((liveRows.length - attention) / liveRows.length) * 100) : 100;
  // Content completeness is its own number: photos and descriptions don't stop an item going live.
  const complete = liveRows.length ? Math.round((liveRows.filter((r) => !r.issues.length).length / liveRows.length) * 100) : 100;
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const drawerProduct = openId ? products.get(openId) : undefined;

  const applyView = (v: SavedView) => {
    setFilters(v.filters);
    setQuery(v.query ?? "");
  };
  const saveView = async () => {
    const name = await ask({ title: t("Save this view"), body: t("The search and filters you have now, kept on this device for next time."), confirmLabel: t("Save view"), field: { label: t("Name"), placeholder: t("For example: Needs photos"), required: true } });
    if (!name) return;
    setSavedViews([...savedViews, { id: `v${Date.now()}`, name, filters, query }]);
    setToast({ kind: "success", text: t("Saved the view \"{name}\" on this device.", { name }) });
  };

  const toggleSelected = (ids: string[], on: boolean) => setSelected((s) => (on ? [...new Set([...s, ...ids])] : s.filter((x) => !ids.includes(x))));

  return (
    <PendingItemsProvider value={pendingItems}>
    <SearchQuery.Provider value={query}>
    <div className={`catalog density-${density}${arranging ? " arranging" : ""}`}>
      <div className="page-head">
        <div>
          <h1>{t("Master Catalog")}</h1>
          <p className="muted">
            {nm(brand)} · {tn(live.products.length, "{n} item", "{n} items")} · {tn(live.categories.length, "{n} section", "{n} sections")} · {tn(brandBranches.length, "used by {n} branch", "used by {n} branches")}
          </p>
        </div>
        <div className="head-actions">
          {can("catalog.edit") && (
            <button className="primary" onClick={() => setDialog({ kind: "add" })}>
              {t("+ Add item")}
            </button>
          )}
          {can("catalog.edit") && <button onClick={() => setDialog({ kind: "add-section" })}>{t("+ Add section")}</button>}
          {can("menu.edit") && (
            <button className={arranging ? "on-toggle" : ""} aria-pressed={arranging} onClick={() => { setArranging(!arranging); setSelected([]); }}>
              {arranging ? t("Done arranging") : t("Arrange")}
            </button>
          )}
          <Popover label={<Glyph name="more" />} title={t("More catalog actions")} className="ghost icon" align="end">
            {(close) => (
              <div role="menu">
                {can("import.run") && (
                  <Link className="menu-item" to={`/brands/${brandId}/import`} onClick={close}>
                    {t("Import from Excel, CSV or PDF")}
                  </Link>
                )}
                <Link className="menu-item" to={`/brands/${brandId}/bulk`} onClick={close}>
                  {t("Open Bulk edit")}
                </Link>
                <Link className="menu-item" to={`/brands/${brandId}/translations`} onClick={close}>
                  {t("Translations")}
                </Link>
                <Link className="menu-item" to={`/brands/${brandId}/history`} onClick={close}>
                  {t("Catalog History")}
                </Link>
                <MenuItem onClick={() => { close(); setShowArchived(true); setTimeout(() => document.getElementById("archived")?.scrollIntoView({ behavior: "smooth" }), 50); }}>
                  {t("Archived items")}
                </MenuItem>
              </div>
            )}
          </Popover>
        </div>
      </div>

      <HealthLine health={health} complete={complete} attention={attention} counts={(["missing_ar", "missing_en", "missing_price", "unplaced", "missing_photo", "missing_desc"] as Issue[]).map((i) => [i, issueCount(i)] as const)} onPick={(i) => setFilters({ ...NO_FILTERS, issues: [i] })} fill={can("catalog.edit") && (issueCount("missing_ar") || issueCount("missing_en")) ? `/brands/${brandId}/translations` : undefined} />

      {arranging ? (
        <div className="arrange-hint">
          <strong>{t("Arrange mode.")}</strong> {t("Drag items within a section, or drag a section by its handle. Each drop saves to the draft; branches show the new order after they publish.")}
        </div>
      ) : (
        <FilterBar query={query} setQuery={setQuery} filters={filters} setFilters={setFilters} sections={live.categories} views={savedViews} applyView={applyView} saveView={saveView} deleteView={(id) => setSavedViews(savedViews.filter((v) => v.id !== id))} density={density} setDensity={setDensity} allOpen={allOpen} setAll={setAll} count={shownIds.length} />
      )}

      {groups.length === 0 && !archivedRows.length && <p className="muted empty">{t("No items match.")} <button className="link" onClick={() => { setQuery(""); setFilters(NO_FILTERS); }}>{t("Clear filters")}</button></p>}

      <div className="ledger-wrap" hidden={!groups.length}>
        <table className="ledger catalog-ledger">
          <colgroup>
            <col className="c-check" />
            <col className="c-item" />
            <col className="c-sections" />
            <col className="c-price" />
            <col className="c-avail" />
            <col className="c-mods" />
            <col className="c-status" />
            <col className="c-more" />
          </colgroup>
          <thead>
            <tr>
              <th aria-label={t("Select")} />
              <th>{t("Item")}</th>
              <th>{t("Menu sections")}</th>
              <th className="num">{t("Master price")}</th>
              <th>{t("Availability")}</th>
              <th>{t("Modifiers")}</th>
              <th>{t("Status")}</th>
              <th aria-label={t("Actions")} />
            </tr>
          </thead>
          {groups.map((g) => (
            <SectionGroup
              key={g.id}
              group={g}
              open={isOpen(g.id)}
              onToggle={() => toggleOpen(g.id)}
              rows={rows}
              sections={live.categories}
              selected={selected}
              onSelect={toggleSelected}
              arranging={arranging}
              onOpenItem={setOpenId}
              onDialog={setDialog}
              onChanged={changed}
              onFailed={failed}
              brandId={brandId!}
              allSections={live.categories}
              filtering={filtering}
            />
          ))}
        </table>
      </div>

      {(showArchived || filters.status.includes("archived")) && (
        <section id="archived" className="archived-block">
          <div className="group-head static">
            <h2 className="group-title">{t("Archived — {n}", { n: all.products.filter((p) => p.archivedAt).length + all.categories.filter((c) => c.archivedAt).length })}</h2>
            <button className="ghost" onClick={() => setShowArchived(false)}>
              {t("Hide")}
            </button>
          </div>
          <p className="muted small">{t("Archived items and sections keep their history. They leave branch menus on the next publish, and Restore brings them back where they were.")}</p>
          <Archived data={all} onChanged={changed} />
        </section>
      )}

      {selected.length > 0 && !arranging && <BulkBar brandId={brandId!} selected={selected} products={products} sections={live.categories} onClear={() => setSelected([])} onDone={async (m) => { setSelected([]); await changed(m); }} />}

      {drawerProduct && (
        <ItemDrawer
          product={drawerProduct}
          sections={live.categories}
          onClose={() => setOpenId(null)}
          onSaved={async (m) => {
            setOpenId(null);
            await changed(m);
          }}
          onChangedInPlace={changed}
        />
      )}

      {dialog?.kind === "add" && <AddItem brandId={brandId!} sections={live.categories} onClose={() => setDialog(null)} onSaved={async (m) => { setDialog(null); await changed(m); }} />}
      {dialog?.kind === "add-section" && <SectionForm brandId={brandId!} onClose={() => setDialog(null)} onSaved={async (m) => { setDialog(null); await changed(m); }} />}
      {dialog?.kind === "rename" && <SectionForm brandId={brandId!} section={dialog.section} onClose={() => setDialog(null)} onSaved={async (m) => { setDialog(null); await changed(m); }} />}
      {dialog?.kind === "sections" && (
        <SectionsDialog product={dialog.product} sections={live.categories} current={live.categories.filter((c) => c.productIds.includes(dialog.product.id)).map((c) => c.id)} onClose={() => setDialog(null)} onSaved={async (m) => { setDialog(null); await changed(m); }} />
      )}
      {dialog?.kind === "modifiers" && <DishOptions product={dialog.product} onClose={() => setDialog(null)} onSaved={async (m) => { setDialog(null); await changed(m); }} />}
      {dialog?.kind === "schedule" && <DishHoursDialog product={dialog.product} onClose={() => setDialog(null)} onSaved={async (m) => { setDialog(null); await changed(m); }} />}

      {toast && (
        <div className={`toast toast-${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          <button className="ghost icon" onClick={() => setToast(null)} aria-label={t("Dismiss")}>
            <Glyph name="close" />
          </button>
        </div>
      )}
    </div>
    </SearchQuery.Provider>
    </PendingItemsProvider>
  );
}

/** One quiet line: how much of the catalog is guest-ready, and shortcuts to what isn't. */
function HealthLine({ health, complete, attention, counts, onPick, fill }: { health: number; complete: number; attention: number; counts: (readonly [Issue, number])[]; onPick: (i: IssueFilter) => void; fill?: string }) {
  const shown = counts.filter(([, n]) => n > 0);
  return (
    <div className="health-line">
      <span className="health-score" title={t("Items with names in both languages, a price and a section.")}>
        {tx("Ready for guests {score}", { score: <strong>{health}%</strong> })}
      </span>
      <span className="health-score" title={t("Items that also have a photo and a description.")}>
        {tx("Content complete {score}", { score: <strong>{complete}%</strong> })}
      </span>
      {!shown.length && <span className="muted">{t("Every item has names in both languages, a price and a section.")}</span>}
      {attention > 0 && (
        <button className="link" onClick={() => onPick("attention")}>
          {tn(attention, "{n} needs attention", "{n} need attention")}
        </button>
      )}
      {shown.map(([i, n]) => (
        <button key={i} className="link quiet" onClick={() => onPick(i)}>
          {t(ISSUE_COUNT[i], { n })}
        </button>
      ))}
      {fill && <Link to={fill}>{t("Fill in translations")}</Link>}
    </div>
  );
}

function FilterBar({
  query,
  setQuery,
  filters,
  setFilters,
  sections,
  views,
  applyView,
  saveView,
  deleteView,
  density,
  setDensity,
  allOpen,
  setAll,
  count,
}: {
  query: string;
  setQuery: (q: string) => void;
  filters: Filters;
  setFilters: (f: Filters) => void;
  sections: Section[];
  views: SavedView[];
  applyView: (v: SavedView) => void;
  saveView: () => void;
  deleteView: (id: string) => void;
  density: Density;
  setDensity: (d: Density) => void;
  allOpen: boolean;
  setAll: (open: boolean) => void;
  count: number;
}) {
  const flip = <K extends "sections" | "status" | "tags" | "issues">(k: K, v: Filters[K][number]) => {
    const list = filters[k] as string[];
    setFilters({ ...filters, [k]: list.includes(v as string) ? list.filter((x) => x !== v) : [...list, v] });
  };
  const sectionName = (id: string) => nameOf(sections.find((s) => s.id === id)?.name ?? { en: t("Section"), ar: "" });
  const active: { label: string; clear: () => void }[] = [
    ...filters.sections.map((id) => ({ label: sectionName(id), clear: () => flip("sections", id) })),
    ...filters.status.map((s) => ({ label: t(STATUS_LABELS[s]), clear: () => flip("status", s) })),
    ...filters.tags.map((t) => ({ label: tagLabel(t), clear: () => flip("tags", t) })),
    ...filters.issues.map((i) => ({ label: t(ISSUE_FILTER_LABELS[i]), clear: () => flip("issues", i) })),
    ...(filters.modifiers ? [{ label: filters.modifiers === "with" ? t("Has modifiers") : t("No modifiers"), clear: () => setFilters({ ...filters, modifiers: "" }) }] : []),
  ];
  const n = (k: keyof Filters) => (Array.isArray(filters[k]) ? (filters[k] as string[]).length : filters[k] ? 1 : 0);
  const label = (text: string, k: keyof Filters) => (
    <>
      {text}
      {n(k) > 0 && <span className="count">{n(k)}</span>}
      <Glyph name="chevron" />
    </>
  );
  return (
    <div className="filters">
      <div className="filter-row">
        <input type="search" className="search" placeholder={t("Search items, SKU or tags · English or عربي")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("Search items")} />
        <Popover label={label(t("Sections"), "sections")} className="filter-btn" panelClass="filter-panel">
          {() => <SectionChecks sections={sections} chosen={filters.sections} onFlip={(id) => flip("sections", id)} />}
        </Popover>
        <Popover label={label(t("Status"), "status")} className="filter-btn" panelClass="filter-panel">
          {() => (
            <div className="check-menu">
              {(Object.keys(STATUS_LABELS) as Status[]).map((s) => (
                <label key={s} className="check">
                  <input type="checkbox" checked={filters.status.includes(s)} onChange={() => flip("status", s)} />
                  <span>{t(STATUS_LABELS[s])}</span>
                </label>
              ))}
            </div>
          )}
        </Popover>
        <Popover label={label(t("Tags"), "tags")} className="filter-btn" panelClass="filter-panel">
          {() => (
            <div className="check-menu">
              {TAGS.map((t) => (
                <label key={t} className="check">
                  <input type="checkbox" checked={filters.tags.includes(t)} onChange={() => flip("tags", t)} />
                  <span>{tagLabel(t)}</span>
                </label>
              ))}
            </div>
          )}
        </Popover>
        <Popover label={<>{t("More filters")}{n("issues") + n("modifiers") > 0 && <span className="count">{n("issues") + n("modifiers")}</span>}<Glyph name="chevron" /></>} className="filter-btn" panelClass="filter-panel">
          {() => (
            <div className="check-menu">
              <p className="eyebrow menu-heading">{t("Content")}</p>
              {(Object.keys(ISSUE_FILTER_LABELS) as IssueFilter[]).map((i) => (
                <label key={i} className="check">
                  <input type="checkbox" checked={filters.issues.includes(i)} onChange={() => flip("issues", i)} />
                  <span>{t(ISSUE_FILTER_LABELS[i])}</span>
                </label>
              ))}
              <p className="eyebrow menu-heading">{t("Modifiers")}</p>
              {(["", "with", "without"] as const).map((m) => (
                <label key={m} className="check">
                  <input type="radio" name="mods" checked={filters.modifiers === m} onChange={() => setFilters({ ...filters, modifiers: m })} />
                  <span>{m === "" ? t("Any") : m === "with" ? t("Has modifiers") : t("No modifiers")}</span>
                </label>
              ))}
              <p className="muted small menu-note">{t("Branch filters (overrides, sold out, promotional prices) are on each branch's Items & Availability.")}</p>
            </div>
          )}
        </Popover>
        <span className="spacer" />
        <Popover label={<>{t("Views|saved")}<Glyph name="chevron" /></>} className="ghost" align="end">
          {(close) => (
            <div role="menu">
              {[...BUILT_IN_VIEWS, ...views].map((v) => (
                <div key={v.id} className="view-row">
                  <MenuItem onClick={() => { close(); applyView(v); }}>{BUILT_IN_VIEWS.includes(v) ? t(v.name) : v.name}</MenuItem>
                  {views.includes(v) && (
                    <button className="ghost icon" aria-label={t("Delete view {name}", { name: v.name })} onClick={() => deleteView(v.id)}>
                      <Glyph name="close" />
                    </button>
                  )}
                </div>
              ))}
              <div className="menu-sep" />
              <MenuItem onClick={() => { close(); saveView(); }} disabled={!isFiltered(filters) && !query.trim()} hint={t("this device")}>
                {t("Save current view…")}
              </MenuItem>
            </div>
          )}
        </Popover>
        <div className="segmented density" role="group" aria-label={t("Row density")}>
          {(["comfortable", "compact"] as const).map((d) => (
            <button key={d} className={density === d ? "on" : ""} aria-pressed={density === d} onClick={() => setDensity(d)}>
              {d === "comfortable" ? t("Comfortable") : t("Compact")}
            </button>
          ))}
        </div>
      </div>
      <div className="filter-row secondary">
        <span className="muted small">{tn(count, "{n} item shown", "{n} items shown")}</span>
        {active.map((a) => (
          <button key={a.label} className="active-filter" onClick={a.clear} aria-label={t("Remove filter {name}", { name: a.label })}>
            {a.label} <Glyph name="close" />
          </button>
        ))}
        {(active.length > 0 || query) && (
          <button className="link" onClick={() => { setFilters(NO_FILTERS); setQuery(""); }}>
            {t("Clear all")}
          </button>
        )}
        <span className="spacer" />
        <button className="link quiet" onClick={() => setAll(!allOpen)}>
          {allOpen ? t("Collapse all sections") : t("Expand all sections")}
        </button>
      </div>
    </div>
  );
}

type Group = { section: Section | null; id: string; total: number; items: string[] };

/** Drag state shared by every section while arranging. */
let dragging: { kind: "item"; sectionId: string; productId: string } | { kind: "section"; sectionId: string } | null = null;

/** The Sections filter: a check per section, with a find box when there are many. */
function SectionChecks({ sections, chosen, onFlip }: { sections: Section[]; chosen: string[]; onFlip: (id: string) => void }) {
  const { shown, box } = useSectionFind(sections, chosen);
  return (
    <>
      {box}
      <div className="menu-scroll check-menu">
        {shown.map((s) => (
          <label key={s.id} className="check">
            <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => onFlip(s.id)} />
            <span>{nameOf(s.name)}</span>
            <small className="muted">{s.productIds.length}</small>
          </label>
        ))}
      </div>
    </>
  );
}

function SectionGroup({
  group,
  open,
  onToggle,
  rows,
  sections,
  selected,
  onSelect,
  arranging,
  onOpenItem,
  onDialog,
  onChanged,
  onFailed,
  brandId,
  allSections,
  filtering,
}: {
  group: Group;
  open: boolean;
  onToggle: () => void;
  rows: Map<string, Row>;
  sections: Section[];
  selected: string[];
  onSelect: (ids: string[], on: boolean) => void;
  arranging: boolean;
  onOpenItem: (id: string) => void;
  onDialog: (d: Dialogs) => void;
  onChanged: (msg?: string) => Promise<void>;
  onFailed: (e: unknown) => void;
  brandId: string;
  allSections: Section[];
  filtering: boolean;
}) {
  const { can } = useSession();
  // Only people who can change something get selection boxes; the bulk bar would have nothing to offer.
  const mayChange = can("catalog.edit") || can("price.edit") || can("menu.edit");
  const ask = useConfirm();
  const { section } = group;
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [sectionDrop, setSectionDrop] = useState(false);
  const saving = useRef(false);
  const picked = group.items.filter((id) => selected.includes(id));
  const allPicked = group.items.length > 0 && picked.length === group.items.length;
  const name = section ? nameOf(section.name) : t("Not in any section");

  const reorderItems = async (productId: string, to: number) => {
    if (!section || saving.current) return;
    const ids = section.productIds.filter((x) => x !== productId);
    ids.splice(to > section.productIds.indexOf(productId) ? to - 1 : to, 0, productId);
    if (ids.join() === section.productIds.join()) return;
    saving.current = true;
    try {
      await api("PUT", `/categories/${section.id}/products`, { productIds: ids });
      await onChanged(t("Moved \"{item}\" in {section}. Guests see it after each branch publishes.", { item: nameOf(rows.get(productId)!.product.name), section: name }));
    } catch (e) {
      onFailed(e);
    } finally {
      saving.current = false;
    }
  };
  const reorderSections = async (moving: string) => {
    if (!section || moving === section.id) return;
    const ids = allSections.map((s) => s.id).filter((x) => x !== moving);
    ids.splice(ids.indexOf(section.id), 0, moving);
    try {
      await api("PUT", `/brands/${brandId}/categories/order`, { categoryIds: ids });
      await onChanged(t("Moved the section \"{name}\". Guests see it after each branch publishes.", { name: nameOf(allSections.find((s) => s.id === moving)!.name) }));
    } catch (e) {
      onFailed(e);
    }
  };
  const moveBy = (productId: string, by: number) => {
    if (!section) return;
    const i = section.productIds.indexOf(productId);
    void reorderItems(productId, by < 0 ? Math.max(0, i - 1) : Math.min(section.productIds.length, i + 2));
  };

  const headDrag = arranging && section && !filtering;
  return (
    <tbody className={`group${open ? " open" : ""}${sectionDrop ? " drop-before" : ""}`}>
      <tr
        className="group-row"
        draggable={!!headDrag}
        onDragStart={(e) => { if (!section) return; dragging = { kind: "section", sectionId: section.id }; e.dataTransfer.effectAllowed = "move"; }}
        onDragOver={(e) => { if (dragging?.kind === "section" && section && dragging.sectionId !== section.id) { e.preventDefault(); setSectionDrop(true); } }}
        onDragLeave={() => setSectionDrop(false)}
        onDrop={(e) => { e.preventDefault(); setSectionDrop(false); if (dragging?.kind === "section") void reorderSections(dragging.sectionId); dragging = null; }}
      >
        <td className="c-check">
          {arranging ? (
            headDrag && <span className="grip" title={t("Drag to move this section")}><Glyph name="grip" /></span>
          ) : (
            mayChange && group.items.length > 0 && <input type="checkbox" checked={allPicked} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && !allPicked; }} onChange={(e) => onSelect(group.items, e.target.checked)} aria-label={t("Select every shown item in {name}", { name })} />
          )}
        </td>
        <td colSpan={6}>
          <button className="group-toggle" onClick={onToggle} aria-expanded={open}>
            <Glyph name={open ? "caret-down" : "caret-right"} />
            <span className="group-title">{section ? mainName(section.name.en, section.name.ar) : name}</span>
            <span className="group-count">
              {filtering && group.items.length !== group.total ? t("{shown} of {total}", { shown: group.items.length, total: group.total }) : group.total}
            </span>
            {section && <OtherName en={section.name.en} ar={section.name.ar} className="group-ar" />}
          </button>
          {!section && <span className="muted small"> {t("Guests can't see these until they are in a section.")}</span>}
        </td>
        <td className="c-more">
          {section && can("catalog.edit") && (
            <Popover label={<Glyph name="more" />} title={t("Actions for the section {name}", { name })} className="ghost icon row-more" align="end">
              {(close) => (
                <div role="menu">
                  <MenuItem onClick={() => { close(); onDialog({ kind: "rename", section }); }}>{t("Rename section")}</MenuItem>
                  <div className="menu-sep" />
                  <MenuItem
                    danger
                    onClick={async () => {
                      close();
                      if (!(await ask({ title: t("Archive the section \"{name}\"?", { name }), body: t("It leaves branch menus on their next publish. Its items stay in the catalog and in their other sections."), confirmLabel: t("Archive section"), danger: true }))) return;
                      try {
                        await api("POST", `/categories/${section.id}/archive`);
                        await onChanged(t("Archived the section \"{name}\". Restore it from Archived.", { name }));
                      } catch (e) {
                        onFailed(e);
                      }
                    }}
                  >
                    {t("Archive section…")}
                  </MenuItem>
                </div>
              )}
            </Popover>
          )}
        </td>
      </tr>
      {open &&
        group.items.map((id, i) => {
          const row = rows.get(id);
          if (!row) return null;
          return (
            <ItemRow
              key={id}
              row={row}
              section={section}
              sections={sections}
              checked={selected.includes(id)}
              onCheck={(on) => onSelect([id], on)}
              arranging={arranging && !!section && !filtering}
              dropBefore={dropAt === i}
              dropAfter={dropAt === group.items.length && i === group.items.length - 1}
              onDragStart={() => { if (section) dragging = { kind: "item", sectionId: section.id, productId: id }; }}
              onDragOver={(e: DragEvent) => {
                if (dragging?.kind !== "item" || !section || dragging.sectionId !== section.id) return;
                e.preventDefault();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setDropAt(e.clientY > r.top + r.height / 2 ? i + 1 : i);
              }}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                const at = dropAt;
                setDropAt(null);
                // Arranging is off while filtering, so the shown items are the section's items in order.
                if (dragging?.kind === "item" && at !== null) void reorderItems(dragging.productId, at);
                dragging = null;
              }}
              onDragEnd={() => { setDropAt(null); dragging = null; }}
              onMove={(by) => moveBy(id, by)}
              onOpen={() => onOpenItem(id)}
              onDialog={onDialog}
              onChanged={onChanged}
              onFailed={onFailed}
            />
          );
        })}
    </tbody>
  );
}

/** The catalog search, so each row can say where it matched. */
const SearchQuery = createContext("");

function ItemRow({
  row,
  section,
  sections,
  checked,
  onCheck,
  arranging,
  dropBefore,
  dropAfter,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMove,
  onOpen,
  onDialog,
  onChanged,
  onFailed,
}: {
  row: Row;
  section: Section | null;
  sections: Section[];
  checked: boolean;
  onCheck: (on: boolean) => void;
  arranging: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  onDragStart: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
  onMove: (by: number) => void;
  onOpen: () => void;
  onDialog: (d: Dialogs) => void;
  onChanged: (msg?: string) => Promise<void>;
  onFailed: (e: unknown) => void;
}) {
  const query = useContext(SearchQuery);
  const hit = useMemo(() => matchedField(row.product, query), [row.product, query]);
  const { can } = useSession();
  // Only people who can change something get selection boxes; the bulk bar would have nothing to offer.
  const mayChange = can("catalog.edit") || can("price.edit") || can("menu.edit");
  const ask = useConfirm();
  const p = row.product;
  const name = nameOf(p.name);
  const memberOf = row.sectionIds.map((id) => sections.find((s) => s.id === id)).filter((s): s is Section => !!s);
  // In a section's group the current section is implied, so list the others first.
  const ordered = section ? [section, ...memberOf.filter((s) => s.id !== section.id)] : memberOf;
  const price = basePrice(p);
  const mods = p.optionGroups.filter((g) => g.options.length);
  const tags = tagKeys(p);
  const serious = row.issues.filter((i) => ["missing_ar", "missing_en", "missing_price", "unplaced"].includes(i));
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      await onChanged(msg);
    } catch (e) {
      onFailed(e);
    }
  };

  return (
    <tr
      className={`item${checked ? " picked" : ""}${dropBefore ? " drop-before" : ""}${dropAfter ? " drop-after" : ""}`}
      onClick={arranging ? undefined : onOpen}
      draggable={arranging}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <td className="c-check" onClick={stop}>
        {arranging ? (
          <span className="grip" title={t("Drag to reorder")}>
            <Glyph name="grip" />
          </span>
        ) : (
          mayChange && <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={t("Select {name}", { name })} />
        )}
      </td>
      <td className="c-item">
        <div className="item-cell">
        <span className="item-line">
          <button type="button" className="item-name" onClick={(e) => { stop(e); if (!arranging) onOpen(); }} tabIndex={arranging ? -1 : 0}>
            {lang() === "ar" ? p.name.ar || p.name.en : p.name.en || <em className="faint">{t("No English name")}</em>}
          </button>
          {tags.length > 0 && (
            <span className="tags">
              {tags.map((t) => (
                <span key={t} className="tag">
                  {tagLabel(t)}
                </span>
              ))}
            </span>
          )}
          {!tags.length && can("catalog.edit") && !arranging && (
            <button type="button" className="add-tag link" onClick={(e) => { stop(e); onOpen(); }}>
              {t("+ Tag")}
            </button>
          )}
        </span>
        <OtherName en={p.name.en} ar={p.name.ar} className="item-ar" missing={<em className="faint">لا يوجد اسم عربي</em>} />
        {hit && <small className="match-note">{t(MATCH_LABELS[hit.field], { value: hit.value ?? "" })}</small>}
        </div>
      </td>
      <td className="c-sections">
        {ordered.length ? (
          <span className="section-chips" title={ordered.map((s) => nameOf(s.name)).join(" · ")}>
            <span className="chip-quiet">{nameOf(ordered[0]!.name)}</span>
            {ordered.length > 1 && <span className="more-count">+{ordered.length - 1}</span>}
          </span>
        ) : (
          <span className="faint">—</span>
        )}
      </td>
      <td className="num c-price">
        {price.amount == null ? <span className="faint">{t("No price")}</span> : <>{price.from && <small className="muted">{t("from")} </small>}{money(price.amount)}</>}
      </td>
      <td className="c-avail" data-label={t("Availability")}>{p.schedule ? <span title={scheduleText(p.schedule)}>{scheduleText(p.schedule)}</span> : <span className="muted">{t("Always")}</span>}</td>
      <td className="c-mods" data-label={t("Modifiers")}>
        {mods.length ? <span title={mods.map((g) => `${nameOf(g.name)}: ${g.options.length}`).join(" · ")}>{tn(mods.length, "{n} group", "{n} groups")}</span> : <span className="faint">—</span>}
      </td>
      <td className="c-status">
        <StatusMark status={row.status} />
        <UnpublishedTag productId={p.id} />
        {serious.length > 0 && (
          <span className="issue" title={serious.map((i) => t(ISSUE_LABELS[i])).join(t(", "))}>
            {t(ISSUE_LABELS[serious[0]!])}
            {serious.length > 1 ? ` +${serious.length - 1}` : ""}
          </span>
        )}
      </td>
      <td className="c-more" onClick={stop}>
        {arranging ? (
          section && (
            <span className="arrow-pair">
              <button className="ghost icon" aria-label={t("Move {name} up", { name })} onClick={() => onMove(-1)}>
                ↑
              </button>
              <button className="ghost icon" aria-label={t("Move {name} down", { name })} onClick={() => onMove(1)}>
                ↓
              </button>
            </span>
          )
        ) : (
          <Popover label={<Glyph name="more" />} title={t("Actions for {name}", { name })} className="ghost icon row-more" align="end">
            {(close) => (
              <div role="menu">
                <MenuItem onClick={() => { close(); onOpen(); }}>{mayChange ? t("Edit details") : t("View details")}</MenuItem>
                {(can("catalog.edit") || can("price.edit")) && <MenuItem onClick={() => { close(); onDialog({ kind: "modifiers", product: p }); }}>{t("Manage modifiers")}</MenuItem>}
                {can("catalog.edit") && <MenuItem onClick={() => { close(); onDialog({ kind: "schedule", product: p }); }}>{t("Availability schedule")}</MenuItem>}
                {can("menu.edit") && <MenuItem onClick={() => { close(); onDialog({ kind: "sections", product: p }); }}>{t("Manage menu sections")}</MenuItem>}
                {can("catalog.edit") && (p.price == null || can("price.edit")) && (memberOf.length === 0 || can("menu.edit")) && (
                  <MenuItem onClick={() => { close(); void act(() => api("POST", `/products/${p.id}/duplicate`), t("Duplicated \"{name}\". The copy sits right below it, named \"{name} (copy)\": rename it, then turn it on in the branches that sell it.", { name })); }}>
                    {t("Duplicate item")}
                  </MenuItem>
                )}
                {(can("menu.edit") && section) || can("catalog.edit") ? <div className="menu-sep" /> : null}
                {can("menu.edit") && section && (
                  <MenuItem onClick={() => { close(); void act(() => api("DELETE", `/categories/${section.id}/products/${p.id}`), memberOf.length > 1 ? t("Removed \"{name}\" from {section}. It stays in the catalog and its other sections. Guests see it after each branch publishes.", { name, section: nameOf(section.name) }) : t("Removed \"{name}\" from {section}. It stays in the catalog. Guests see it after each branch publishes.", { name, section: nameOf(section.name) })); }}>
                    {t("Remove from {section}", { section: nameOf(section.name) })}
                  </MenuItem>
                )}
                {can("catalog.edit") && (
                  <MenuItem
                    danger
                    onClick={async () => {
                      close();
                      if (!(await ask({ title: t("Archive \"{name}\"?", { name }), body: t("It leaves every branch menu on the next publish. You can restore it from Archived items."), confirmLabel: t("Archive item"), danger: true }))) return;
                      void act(() => api("POST", `/products/${p.id}/archive`), t("Archived \"{name}\". It leaves every branch menu on the next publish; restore it from Archived.", { name }));
                    }}
                  >
                    {t("Archive item…")}
                  </MenuItem>
                )}
              </div>
            )}
          </Popover>
        )}
      </td>
    </tr>
  );
}

/** A small mark and a word, so status never relies on colour alone. */
export function StatusMark({ status }: { status: Status | "sold_out" | "hidden" | "override" | "draft"; children?: ReactNode }) {
  const label: Record<string, string> = { ...STATUS_LABELS, sold_out: "Sold out", hidden: "Hidden", override: "Branch override", draft: "Draft change" };
  return (
    <span className={`status status-${status}`}>
      <span className="mark" aria-hidden />
      {t(label[status]!)}
    </span>
  );
}
