import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { SAVED_EVENT, editCount, get, setSupportOrg, type Branch, type Brand } from "./api";
import { useSession } from "./session";
import { Loading, MenuItem, Notice, Popover, dateTime, useLoad, useStored } from "./ui";
import { InboxLink } from "./pages/Notifications";
import { UnpublishedChanges, usePending } from "./UnpublishedChanges";
import { LangSwitch, nm, t, tn, tx } from "./i18n";
import { dispatchUrl } from "./hosts";

interface Org {
  brands: Brand[];
  branches: Branch[];
  reload: () => Promise<void>;
}

export const OrgContext = createContext<Org | null>(null);

/** Links under a sidebar item. Kept in the page while closed so opening and closing can slide. */
function NavSub({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="nav-sub" data-open={open} inert={!open}>
      <div>{children}</div>
    </div>
  );
}

export function useOrg(): Org {
  const o = useContext(OrgContext);
  if (!o) throw new Error("useOrg outside the restaurant shell");
  return o;
}

/** Which brand and branch the screens work on. Remembered between visits on this device. */
const REMEMBER = "menu-manager:place";

function remembered(): { brandId?: string; branchId?: string } {
  try {
    return JSON.parse(localStorage.getItem(REMEMBER) ?? "{}");
  } catch {
    return {};
  }
}

/** What a brand-level page works on, shown in the scope bar. */
const BRAND_SCOPE: Record<string, string> = {
  catalog: "Master Catalog",
  import: "Master Catalog",
  export: "Master Catalog",
  bulk: "Master Catalog",
  "delivery-prices": "Master Catalog",
  translations: "Master Catalog",
  history: "Master Catalog",
  menus: "All branches",
  offers: "All branches",
  design: "All branches",
  banners: "All branches",
  branding: "All branches",
  branches: "All branches",
  compare: "All branches",
  publish: "All branches",
};

/**
 * Layout for restaurant people. The scope bar says exactly what is being edited (a brand's master
 * catalog, or one branch) and who it affects; the sidebar groups tools by that scope.
 */
export function RestaurantShell() {
  const { me, can, signOut } = useSession();
  const navigate = useNavigate();
  /** A full reload, so nothing loaded for the organization stays on screen in the console. */
  const exitSupport = () => {
    setSupportOrg(null);
    window.location.assign("/console");
  };
  const location = useLocation();
  const params = useParams();

  const { data, error, reload } = useLoad(async () => {
    const brands = await get<Brand[]>("/brands");
    const lists = await Promise.all(brands.map((b) => get<Branch[]>(`/brands/${b.id}/branches`)));
    return { brands, branches: lists.flat() };
  }, []);

  const branches = data?.branches ?? [];
  const brands = data?.brands ?? [];
  const branchFromUrl = params.branchId ? branches.find((b) => b.id === params.branchId) : undefined;
  const brandId = params.brandId ?? branchFromUrl?.brandId ?? remembered().brandId ?? brands[0]?.id;
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const branchId = params.branchId ?? (brandBranches.some((b) => b.id === remembered().branchId) ? remembered().branchId : brandBranches[0]?.id);
  const brand = brands.find((b) => b.id === brandId);
  const branch = branches.find((b) => b.id === branchId);
  const section = location.pathname.split("/")[3] ?? "";
  // Analytics also has brand and branch addresses, but it reads across scopes rather than editing one.
  const scope: "master" | "branch" | "org" = location.pathname.startsWith("/branches/") ? "branch" : location.pathname.startsWith("/brands/") ? "master" : "org";

  useEffect(() => {
    if (brandId) {
      try {
        localStorage.setItem(REMEMBER, JSON.stringify({ brandId, branchId }));
      } catch {
        /* private mode: nothing to remember */
      }
    }
  }, [brandId, branchId]);

  const [menuOpen, setMenuOpen] = usePhoneMenu();
  const [collapsed, setCollapsed] = useStored("menu-manager:nav-collapsed", false);
  const pending = usePending(brandBranches.map((b) => b.id));
  const [othersOpen, setOthersOpen] = useStored("menu-manager:nav-other-branches", false);

  if (me?.organizationSuspended)
    return (
      <main className="page stack">
        <Notice kind="error">{t("Your organization's access has been suspended by the platform. Contact support to restore it.")}</Notice>
        <p>
          <button className="ghost" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
            {t("Sign out")}
          </button>
        </p>
      </main>
    );
  if (error) return <main className="page"><Notice kind="error">{error}</Notice></main>;
  if (!data) return <main className="page"><Loading /></main>;

  /** Another brand: same kind of screen, in the same scope. */
  const switchBrand = (nextBrandId: string) => {
    const nb = branches.find((b) => b.brandId === nextBrandId)?.id;
    if (scope === "branch" && nb) navigate(`/branches/${nb}/${section || "menu"}`);
    else if (scope === "master") navigate(`/brands/${nextBrandId}/${section || "catalog"}`);
    else navigate(`/brands/${nextBrandId}/catalog`);
  };
  /** The master catalog or one branch. A branch keeps the same branch screen when there is one. */
  const switchScope = (nextBranchId: string | null) => {
    if (!nextBranchId) navigate(`/brands/${brandId}/catalog`);
    else navigate(`/branches/${nextBranchId}/${scope === "branch" ? section || "menu" : "menu"}`);
  };

  /** Unpublished changes waiting at a branch, for the sidebar counts. */
  const countOf = (id: string) => editCount(pending.data?.get(id)?.changes ?? []);
  const otherBranches = brandBranches.filter((b) => b.id !== branch?.id);
  const scopeName = scope === "branch" ? nm(branch) : scope === "master" ? t(BRAND_SCOPE[section] ?? "Master Catalog") : t("Organization");
  const mayBulk = can("price.edit") || can("branch.assign") || can("branch.price.edit") || can("availability.submit") || can("availability.publish");

  return (
    <OrgContext.Provider value={{ brands, branches, reload }}>
      <div className={`shell${collapsed ? " nav-collapsed" : ""}`}>
        <header className="topbar">
          <button className="ghost icon nav-toggle" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? t("Show navigation") : t("Hide navigation")} title={collapsed ? t("Show navigation") : t("Hide navigation")}>
            <Glyph name="sidebar" />
          </button>
          <MenuToggle open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} />
          <span className="brand-mark">{t("Menu Manager")}</span>
          {brand && (
            <nav className="scopebar" aria-label={t("What you are editing")}>
              <Popover label={<><span className="scope-name">{nm(brand)}</span><Glyph name="chevron" /></>} className="scope-btn" title={t("Brand: {name}. Change brand", { name: nm(brand) })}>
                {(close) => (
                  <div role="menu">
                    <p className="eyebrow menu-heading">{t("Brand")}</p>
                    {brands.map((b) => (
                      <MenuItem key={b.id} onClick={() => { close(); switchBrand(b.id); }} hint={b.id === brandId ? t("current") : undefined}>
                        {nm(b)}
                      </MenuItem>
                    ))}
                  </div>
                )}
              </Popover>
              <span className="scope-sep" aria-hidden>/</span>
              <Popover label={<><span className="scope-name">{scopeName}</span><Glyph name="chevron" /></>} className={`scope-btn scope-${scope}`} title={t("Editing: {name}. Change", { name: scopeName ?? "" })} panelClass="scope-panel">
                {(close) => <ScopePicker brandName={nm(brand)} branches={brandBranches} current={scope === "branch" ? branchId ?? null : scope === "master" ? null : undefined} onPick={(id) => { close(); switchScope(id); }} />}
              </Popover>
            </nav>
          )}
          <span className="spacer" />
          {brand && <UnpublishedChanges scope={scope} brandId={brandId} branch={branch} brandBranches={brandBranches} />}
          <InboxLink />
          <LangSwitch />
          <span className="muted who">{me?.user.name || me?.user.email}</span>
        </header>
        {me?.support && (
          <div className="notice notice-warning support-banner" role="status">
            {tx("Support view of {org}, read-only until {until}. Changes are refused and every page you open is recorded in their activity log.", { org: <strong>{me.support.organizationName}</strong>, until: dateTime(me.support.expiresAt) })}{" "}
            <button className="ghost" onClick={() => void exitSupport()}>
              {t("Back to the console")}
            </button>
          </div>
        )}
        <Rail brandId={brand?.id} branchId={branchId} can={can} />
        <div className={`nav-scrim${menuOpen ? " open" : ""}`} onClick={() => setMenuOpen(false)} aria-hidden />
        <nav id="sidebar" className={`sidebar${menuOpen ? " open" : ""}`} aria-label={t("Main")}>
          <div className="nav-user">
            <span className="avatar" aria-hidden>{initials(me?.user.name || me?.user.email || "")}</span>
            <span className="nav-user-text">
              <strong>{me?.user.name || t("Your account")}</strong>
              <span>{me?.user.email}</span>
            </span>
            <MenuClose onClose={() => setMenuOpen(false)} />
          </div>
          {brand && (
            <>
              <p className="nav-heading">{nm(brand)}</p>
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/catalog`}><NavIcon name="catalog" /><span className="nav-label">{t("Master Catalog")}</span></NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/menus`}><NavIcon name="menus" /><span className="nav-label">{t("Menus")}</span></NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/offers`}><NavIcon name="offers" /><span className="nav-label">{t("Promotions")}</span></NavLink>}
              {can("catalog.view") && (
                <NavLink className="has-sub" data-open={section === "design" || section === "banners" || section === "branding"} to={`/brands/${brand.id}/design`}>
                  <NavIcon name="design" /><span className="nav-label">{t("Menu Design")}</span>
                  <span className="nav-caret" aria-hidden />
                </NavLink>
              )}
              {can("catalog.view") && (
                <NavSub open={section === "design" || section === "banners" || section === "branding"}>
                  <NavLink className="sub" to={`/brands/${brand.id}/branding`}>
                    {t("Branding")}
                  </NavLink>
                  <NavLink className="sub" to={`/brands/${brand.id}/banners`}>
                    {t("Banners")}
                  </NavLink>
                </NavSub>
              )}
              {can("catalog.view") && (
                <NavLink className="has-sub" data-open={section === "branches" || section === "compare"} to={`/brands/${brand.id}/branches`}>
                  <NavIcon name="branches" /><span className="nav-label">{t("Branches")}</span>
                  <span className="nav-caret" aria-hidden />
                </NavLink>
              )}
              {can("catalog.view") && (
                <NavSub open={section === "branches" || section === "compare"}>
                  <NavLink className="sub" to={`/brands/${brand.id}/compare`}>
                    {t("Branch comparison")}
                  </NavLink>
                </NavSub>
              )}
              {mayBulk && <NavLink to={`/brands/${brand.id}/bulk`}><NavIcon name="bulk" /><span className="nav-label">{t("Bulk edit")}</span></NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/delivery-prices`}><NavIcon name="delivery" /><span className="nav-label">{t("Delivery prices")}</span></NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/translations`}><NavIcon name="translate" /><span className="nav-label">{t("Translations")}</span></NavLink>}
              {can("import.run") && <NavLink to={`/brands/${brand.id}/import`}><NavIcon name="import" /><span className="nav-label">{t("Import")}</span></NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/export`}><NavIcon name="export" /><span className="nav-label">{t("Export")}</span></NavLink>}
              {can("publish") && <NavLink to={`/brands/${brand.id}/publish`}><NavIcon name="publish" /><span className="nav-label">{t("Multi-branch Publishing")}</span></NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/history`}><NavIcon name="history" /><span className="nav-label">{t("Catalog History")}</span></NavLink>}
            </>
          )}
          {brand && branch && brandBranches.length > 0 && (
            <>
              {/* One branch's tools at a time: the branch being worked on, then the others folded away. */}
              <p className="nav-heading">{t("Branch")}</p>
              <div className="nav-branch-group">
                <NavLink className="nav-branch has-sub current" data-open to={`/branches/${branch.id}/menu`} end>
                  <span className="nav-label">{nm(branch)}</span>
                  <NavCount n={countOf(branch.id)} />
                  <span className="nav-caret" aria-hidden />
                </NavLink>
                <NavSub open>
                  <NavLink className="sub" to={`/branches/${branch.id}/menu`}>{t("Items & Availability")}</NavLink>
                  <NavLink className="sub" to={`/branches/${branch.id}/overrides`}>{t("Overrides")}</NavLink>
                  <NavLink className="sub" to={`/branches/${branch.id}/schedule`}>{t("Menus & Scheduling")}</NavLink>
                  <NavLink className="sub" to={`/branches/${branch.id}/publish`}>{t("Preview & Publish")}</NavLink>
                  <NavLink className="sub" to={`/branches/${branch.id}/qr`}>{t("QR Codes & Links")}</NavLink>
                  <NavLink className="sub" to={`/branches/${branch.id}/history`}>{t("Publishing History")}</NavLink>
                  {can("orders.prepare") && <NavLink className="sub" to={`/branches/${branch.id}/board`}>{t("Incoming orders")}</NavLink>}
                  {can("dispatch.policy.edit") && <NavLink className="sub" to={`/branches/${branch.id}/zones`}>{t("Delivery zones")}</NavLink>}
                  {/* Only organizations with Crumb Dispatch hand out dispatch.* capabilities. */}
                  {can("dispatch.view") && <DispatchLink branchId={branch.id} />}
                </NavSub>
              </div>
              {otherBranches.length > 0 && (
                <div className="nav-branch-group">
                  <button type="button" className="nav-branch nav-others has-sub" data-open={othersOpen} aria-expanded={othersOpen} onClick={() => setOthersOpen(!othersOpen)}>
                    <span className="nav-label">{tn(otherBranches.length, "{n} other branch", "{n} other branches")}</span>
                    <NavCount n={otherBranches.reduce((n, b) => n + (countOf(b.id) ?? 0), 0)} />
                    <span className="nav-caret" aria-hidden />
                  </button>
                  <NavSub open={othersOpen}>
                    {otherBranches.map((b) => (
                      <NavLink key={b.id} className="sub nav-other" to={`/branches/${b.id}/${scope === "branch" ? section || "menu" : "menu"}`} title={t("Open the {name} branch", { name: nm(b) })}>
                        <span className="nav-label">{nm(b)}</span>
                        <NavCount n={countOf(b.id)} />
                      </NavLink>
                    ))}
                  </NavSub>
                </div>
              )}
            </>
          )}
          <p className="nav-heading">{t("Organization")}</p>
          {can("analytics.view") && <NavLink to="/analytics"><NavIcon name="analytics" /><span className="nav-label">{t("Analytics")}</span></NavLink>}
          {can("qr.manage") && brands.length > 1 && <NavLink to="/places"><NavIcon name="qr" /><span className="nav-label">{t("Multi-brand QR codes")}</span></NavLink>}
          {/* Only organizations with Crumb Loyalty hand out loyalty capabilities (settings, till, corrections). */}
          {(can("loyalty.manage") || can("loyalty.redeem") || can("loyalty.adjust")) && <NavLink to="/loyalty"><NavIcon name="loyalty" /><span className="nav-label">{t("Loyalty")}</span></NavLink>}
          {(can("access.grant") || can("roles.manage")) && <NavLink to="/team"><NavIcon name="team" /><span className="nav-label">{t("Team & Roles")}</span></NavLink>}
          <NavLink to="/approvals" className="has-count"><NavIcon name="approvals" /><span className="nav-label">{t("Approvals")}</span><WaitingCount /></NavLink>
          {can("audit.view") && <NavLink to="/audit"><NavIcon name="audit" /><span className="nav-label">{t("Audit Log")}</span></NavLink>}
          {!me?.support && <NavLink to="/account"><NavIcon name="account" /><span className="nav-label">{t("Your account")}</span></NavLink>}
          <button className="ghost signout" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
            {t("Sign out")}
          </button>
        </nav>
        <main className="page">
          {brands.length === 0 ? (
            <Notice>{t("You don't have access to any brand yet. Ask an Owner to add you.")}</Notice>
          ) : (
            <>
              {brand && scope !== "org" && <ScopeLine scope={scope} section={section} brandName={nm(brand)} branchName={nm(branch)} />}
              <Outlet context={{ brandId, branchId }} />
            </>
          )}
        </main>
      </div>
    </OrgContext.Provider>
  );
}

/** The scope menu: the brand's master catalog, then its branches (searchable when there are many). */
function ScopePicker({ brandName, branches, current, onPick }: { brandName: string; branches: Branch[]; current: string | null | undefined; onPick: (branchId: string | null) => void }) {
  const [q, setQ] = useState("");
  const shown = branches.filter((b) => !q.trim() || `${b.nameEn} ${b.nameAr}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div role="menu">
      <MenuItem onClick={() => onPick(null)} hint={current === null ? t("current") : undefined}>
        <strong>{t("Master Catalog")}</strong>
        <small className="muted block">{t("Defaults for every {brand} branch", { brand: brandName })}</small>
      </MenuItem>
      <p className="eyebrow menu-heading">{t("Branches")} · {branches.length}</p>
      {branches.length > 8 && <input type="search" className="menu-search" placeholder={t("Find a branch")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label={t("Find a branch")} />}
      <div className="menu-scroll">
        {shown.map((b) => (
          <MenuItem key={b.id} onClick={() => onPick(b.id)} hint={b.id === current ? t("current") : undefined}>
            {nm(b)}
          </MenuItem>
        ))}
        {!shown.length && <p className="muted menu-empty">{t("No branch matches.")}</p>}
      </div>
    </div>
  );
}

/** One quiet line at the top of every brand or branch page: what this page changes, and for whom. */
function ScopeLine({ scope, section, brandName, branchName }: { scope: "master" | "branch"; section: string; brandName: string; branchName: string }) {
  // Dispatch runs the branch's deliveries; it changes nothing on the menu.
  if (section === "dispatch") return null;
  if (scope === "branch")
    return (
      <p className="scope-line branch">
        <span className="eyebrow">{t("Branch")}</span>
        {t("Changes here affect {branch} only. Names, descriptions and default prices come from the {brand} Master Catalog.", { branch: branchName, brand: brandName })}
      </p>
    );
  const master = (BRAND_SCOPE[section] ?? "Master Catalog") === "Master Catalog";
  return (
    <p className="scope-line master">
      <span className="eyebrow">{master ? t("Master") : t("Brand-wide")}</span>
      {master
        ? t("Changes here become the default for every branch unless that branch has an override.")
        : section === "design"
          ? t("Applies across {brand} branches. Guests see design changes only after Publish design.", { brand: brandName })
          : section === "branding"
            ? t("Kept for every {brand} branch. Nothing here changes a menu until Menu Design uses it.", { brand: brandName })
          : t("Applies across {brand} branches. Each branch shows changes after it publishes.", { brand: brandName })}
    </p>
  );
}

/** Small line icons drawn in the text colour. */
export function Glyph({ name }: { name: "chevron" | "sidebar" | "menu" | "more" | "grip" | "caret-right" | "caret-down" | "close" }) {
  const paths: Record<string, string> = {
    chevron: "M4 6l4 4 4-4",
    sidebar: "M2.5 3.5h11v9h-11zM6 3.5v9",
    menu: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11",
    more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
    grip: "M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01",
    "caret-right": "M6 4l4 4-4 4",
    "caret-down": "M4 6l4 4 4-4",
    close: "M4 4l8 8M12 4l-8 8",
  };
  const dots = name === "more" || name === "grip";
  return (
    <svg className={`glyph glyph-${name}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth={dots ? 2.4 : 1.4} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

/** How many approval requests are waiting on someone other than their requester, shown next to Approvals. */
function WaitingCount() {
  const { me } = useSession();
  const location = useLocation();
  const [n, setN] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    window.addEventListener(SAVED_EVENT, bump);
    return () => window.removeEventListener(SAVED_EVENT, bump);
  }, []);
  useEffect(() => {
    let live = true;
    get<{ requestedBy: string }[]>("/approval-requests?status=pending")
      .then((rows) => live && setN(rows.filter((r) => r.requestedBy !== me?.user.id).length))
      .catch(() => live && setN(0));
    return () => {
      live = false;
    };
  }, [me?.user.id, location.pathname, tick]);
  return n ? <span className="nav-waiting" title={t("{n} waiting for approval", { n })}>{n}</span> : null;
}

/** Line icons for the sidebar and rail, 18px, drawn in the text colour. */
const ICONS: Record<string, string> = {
  loyalty: "M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM10 6l1.2 2.6 2.8.3-2.1 1.9.6 2.8L10 12.2l-2.5 1.4.6-2.8-2.1-1.9 2.8-.3z",
  catalog: "M4 5.5h12M4 10h12M4 14.5h7M15 13l2 2-2 2",
  menus: "M5 3.5h10v13H5zM8 7h4M8 10h4M8 13h2",
  offers: "M10 3l1.8 4.6L16.5 8l-3.6 3 1.1 4.8L10 13.4 6 15.8l1.1-4.8L3.5 8l4.7-.4z",
  design: "M10 3.5a6.5 6.5 0 100 13c1 0 1.4-.7 1.1-1.6-.4-1 .3-1.9 1.3-1.9h1.6a2.5 2.5 0 002.5-2.5A6.5 6.5 0 0010 3.5zM6.5 9.5h.01M9 6.5h.01M12.5 7h.01",
  branches: "M3.5 8l1.2-4h10.6l1.2 4M3.5 8v8.5h13V8M3.5 8h13M8 16.5v-4h4v4",
  bulk: "M4 5h12M4 10h12M4 15h12M4 5h.01",
  import: "M10 3.5v9M6.5 9l3.5 3.5L13.5 9M4 16.5h12",
  export: "M10 12.5v-9M6.5 7L10 3.5 13.5 7M4 16.5h12",
  translate: "M2.5 4.5h7M6 3v1.5M4 4.5c.5 2.5 2 4.5 4.5 5.5M8 4.5c-.5 2.5-2 4.5-4.5 5.5M10 16.5l3-7.5 3 7.5M11 14h4",
  delivery: "M2.5 6h9v7h-9zM11.5 8.5h3l2.5 2.5V13h-5.5M5.5 15.5a1.5 1.5 0 1 0 0-.01M14 15.5a1.5 1.5 0 1 0 0-.01",
  publish: "M3.5 10l13-6-4.5 13-2.5-5.5zM10 11.5l6.5-7.5",
  history: "M10 5.5V10l3 2M3.5 10a6.5 6.5 0 106.5-6.5c-2.2 0-4 1.1-5.2 2.7M4.8 3.5v2.7h2.7",
  analytics: "M4 16.5V9M8 16.5V4M12 16.5v-5M16 16.5V7",
  team: "M7.5 9a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3 16.5c0-2.5 2-4.5 4.5-4.5S12 14 12 16.5M13 4.2a2.5 2.5 0 010 4.6M14.5 12.2c1.5.6 2.5 2.2 2.5 4.3",
  approvals: "M4 10.5l3.5 3.5L16 5.5",
  audit: "M5.5 3.5h7l3 3v10h-10zM8 9h5M8 12h5M8 15h3",
  qr: "M4 4h4.5v4.5H4zM11.5 4H16v4.5h-4.5zM4 11.5h4.5V16H4zM11.5 11.5h1.5M15 11.5h1M11.5 14.5v1.5M14 14h2v2h-2z",
  account: "M10 9.5a3 3 0 100-6 3 3 0 000 6zM4 16.5c.6-3 3-4.5 6-4.5s5.4 1.5 6 4.5",
  home: "M3.5 9.5L10 4l6.5 5.5M5.5 8v8.5h9V8",
  settings: "M10 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4",
  mark: "M10 3v14M4 6.5l12 7M16 6.5l-12 7",
};
function NavIcon({ name }: { name: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}
/** A small count in a pill, only when there is something to count. */
function NavCount({ n }: { n?: number }) {
  return n ? <span className="nav-count" title={tn(n, "{n} unpublished change", "{n} unpublished changes")}>{n}</span> : null;
}
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

/** The dark rail on the far left: the places people go most, as icons. */
function Rail({ brandId, branchId, can }: { brandId?: string; branchId?: string; can: (p: string) => boolean }) {
  const links = [
    brandId && can("catalog.view") && { to: `/brands/${brandId}/catalog`, icon: "catalog", label: t("Master Catalog") },
    branchId && { to: `/branches/${branchId}/menu`, icon: "branches", label: t("Branch menu") },
    brandId && can("catalog.view") && { to: `/brands/${brandId}/offers`, icon: "offers", label: t("Promotions") },
    brandId && can("catalog.view") && { to: `/brands/${brandId}/design`, icon: "design", label: t("Menu Design") },
    can("analytics.view") && { to: "/analytics", icon: "analytics", label: t("Analytics") },
    (can("access.grant") || can("roles.manage")) && { to: "/team", icon: "team", label: t("Team & Roles") },
  ].filter(Boolean) as { to: string; icon: string; label: string }[];
  return (
    <aside className="rail" aria-label={t("Shortcuts")}>
      <div className="rail-dark">
        <span className="rail-mark" aria-hidden><NavIcon name="mark" /></span>
        <span className="rail-sep" aria-hidden />
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} className="rail-link" title={l.label} aria-label={l.label}>
            <NavIcon name={l.icon} />
          </NavLink>
        ))}
      </div>
      <span className="rail-label" aria-hidden>{t("Menu Manager")} · 2026</span>
      <NavLink to="/account" className="rail-link rail-settings" title={t("Your account")} aria-label={t("Your account")}>
        <NavIcon name="settings" />
      </NavLink>
    </aside>
  );
}

/** Layout for platform admins (super admin console). */
/** The sidebar on phones: a panel over the page, closed by a page change, Escape, the scrim or its close button. */
function usePhoneMenu() {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return [open, setOpen] as const;
}

function MenuToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button className="ghost menu-toggle" onClick={onToggle} aria-expanded={open} aria-controls="sidebar">
      <Glyph name="menu" />
      <span>{t("Menu|toggle")}</span>
    </button>
  );
}

function MenuClose({ onClose }: { onClose: () => void }) {
  return (
    <button className="ghost icon nav-close" onClick={onClose} aria-label={t("Close the menu")} title={t("Close the menu")}>
      <Glyph name="close" />
    </button>
  );
}

export function ConsoleShell() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = usePhoneMenu();
  return (
    <div className="shell">
      <header className="topbar">
        <MenuToggle open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} />
        <span className="brand-mark">{t("Menu Manager")}</span>
        <span className="scope-static">{t("Platform console")}</span>
        <span className="spacer" />
        <InboxLink />
        <LangSwitch />
        <span className="muted who">{me?.user.name || me?.user.email}</span>
      </header>
      <div className={`nav-scrim${menuOpen ? " open" : ""}`} onClick={() => setMenuOpen(false)} aria-hidden />
      <nav id="sidebar" className={`sidebar${menuOpen ? " open" : ""}`} aria-label={t("Console")}>
        <MenuClose onClose={() => setMenuOpen(false)} />
        <NavLink to="/console" end>
          {t("Organizations and Owners")}
        </NavLink>
        <NavLink to="/console/admins">{t("Platform admins")}</NavLink>
        {me?.user.platformRole === "super_admin" && <NavLink to="/console/analytics">{t("Analytics, all restaurants")}</NavLink>}
        {me?.user.platformRole === "super_admin" && <NavLink to="/console/operations">{t("Running costs and reliability")}</NavLink>}
        {me?.user.platformRole === "super_admin" && <NavLink to="/console/suggestions">{t("Feature suggestions")}</NavLink>}
        <NavLink to="/account">{t("Your account")}</NavLink>
        <button className="ghost signout" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
          {t("Sign out")}
        </button>
      </nav>
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}

/** The Dispatcher Console opens on its own address where there is one (dispatch.crumblabs.app). */
function DispatchLink({ branchId }: { branchId: string }) {
  const href = dispatchUrl(`/branches/${branchId}`);
  return href ? (
    <a className="sub" href={href}>
      {t("Dispatch")}
    </a>
  ) : (
    <NavLink className="sub" to={`/branches/${branchId}/dispatch`}>
      {t("Dispatch")}
    </NavLink>
  );
}
