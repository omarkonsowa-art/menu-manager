import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { SAVED_EVENT, get, setSupportOrg, type Branch, type Brand } from "./api";
import { useSession } from "./session";
import { Loading, MenuItem, Notice, Popover, dateTime, useLoad, useStored } from "./ui";
import { InboxLink } from "./pages/Notifications";
import { UnpublishedChanges } from "./UnpublishedChanges";

interface Org {
  brands: Brand[];
  branches: Branch[];
  reload: () => Promise<void>;
}

const OrgContext = createContext<Org | null>(null);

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
  bulk: "Master Catalog",
  history: "Master Catalog",
  menus: "All branches",
  offers: "All branches",
  design: "All branches",
  banners: "All branches",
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

  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useStored("menu-manager:nav-collapsed", false);
  useEffect(() => setMenuOpen(false), [location.pathname]);

  if (me?.organizationSuspended)
    return (
      <main className="page stack">
        <Notice kind="error">Your organization's access has been suspended by the platform. Contact support to restore it.</Notice>
        <p>
          <button className="ghost" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
            Sign out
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

  const scopeName = scope === "branch" ? branch?.nameEn : scope === "master" ? BRAND_SCOPE[section] ?? "Master Catalog" : "Organization";
  const mayBulk = can("price.edit") || can("branch.assign") || can("branch.price.edit") || can("availability.submit") || can("availability.publish");

  return (
    <OrgContext.Provider value={{ brands, branches, reload }}>
      <div className={`shell${collapsed ? " nav-collapsed" : ""}`}>
        <header className="topbar">
          <button className="ghost icon nav-toggle" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "Show navigation" : "Hide navigation"} title={collapsed ? "Show navigation" : "Hide navigation"}>
            <Glyph name="sidebar" />
          </button>
          <button className="ghost menu-toggle" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-controls="sidebar">
            Menu
          </button>
          <span className="brand-mark">Menu Manager</span>
          {brand && (
            <nav className="scopebar" aria-label="What you are editing">
              <Popover label={<>{brand.nameEn}<Glyph name="chevron" /></>} className="scope-btn" title={`Brand: ${brand.nameEn}. Change brand`}>
                {(close) => (
                  <div role="menu">
                    <p className="eyebrow menu-heading">Brand</p>
                    {brands.map((b) => (
                      <MenuItem key={b.id} onClick={() => { close(); switchBrand(b.id); }} hint={b.id === brandId ? "current" : undefined}>
                        {b.nameEn}
                      </MenuItem>
                    ))}
                  </div>
                )}
              </Popover>
              <span className="scope-sep" aria-hidden>/</span>
              <Popover label={<>{scopeName}<Glyph name="chevron" /></>} className={`scope-btn scope-${scope}`} title={`Editing: ${scopeName}. Change`} panelClass="scope-panel">
                {(close) => <ScopePicker brandName={brand.nameEn} branches={brandBranches} current={scope === "branch" ? branchId ?? null : scope === "master" ? null : undefined} onPick={(id) => { close(); switchScope(id); }} />}
              </Popover>
            </nav>
          )}
          <span className="spacer" />
          {brand && <UnpublishedChanges scope={scope} brandId={brandId} branch={branch} brandBranches={brandBranches} />}
          <InboxLink />
          <span className="muted who">{me?.user.name || me?.user.email}</span>
        </header>
        {me?.support && (
          <div className="notice notice-warning support-banner" role="status">
            Support view of <strong>{me.support.organizationName}</strong>, read-only until {dateTime(me.support.expiresAt)}. Changes are refused and every page you open is recorded in their activity log.{" "}
            <button className="ghost" onClick={() => void exitSupport()}>
              Back to the console
            </button>
          </div>
        )}
        <nav id="sidebar" className={`sidebar${menuOpen ? " open" : ""}`} aria-label="Main">
          {brand && (
            <>
              <p className="nav-heading">{brand.nameEn}</p>
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/catalog`}>Master Catalog</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/menus`}>Menus</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/offers`}>Promotions</NavLink>}
              {can("catalog.view") && (
                <NavLink className="has-sub" data-open={section === "design" || section === "banners"} to={`/brands/${brand.id}/design`}>
                  <span>Media &amp; Design</span>
                  <span className="nav-caret" aria-hidden />
                </NavLink>
              )}
              {can("catalog.view") && (
                <NavSub open={section === "design" || section === "banners"}>
                  <NavLink className="sub" to={`/brands/${brand.id}/banners`}>
                    Banners
                  </NavLink>
                </NavSub>
              )}
              {can("catalog.view") && (
                <NavLink className="has-sub" data-open={section === "branches" || section === "compare"} to={`/brands/${brand.id}/branches`}>
                  <span>Branches</span>
                  <span className="nav-caret" aria-hidden />
                </NavLink>
              )}
              {can("catalog.view") && (
                <NavSub open={section === "branches" || section === "compare"}>
                  <NavLink className="sub" to={`/brands/${brand.id}/compare`}>
                    Branch comparison
                  </NavLink>
                </NavSub>
              )}
              {mayBulk && <NavLink to={`/brands/${brand.id}/bulk`}>Bulk edit</NavLink>}
              {can("import.run") && <NavLink to={`/brands/${brand.id}/import`}>Import</NavLink>}
              {can("publish") && <NavLink to={`/brands/${brand.id}/publish`}>Multi-branch Publishing</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/history`}>Catalog History</NavLink>}
            </>
          )}
          {brand && brandBranches.length > 0 && (
            <>
              <p className="nav-heading">Branches</p>
              {brandBranches.map((b) => {
                const open = scope === "branch" && b.id === branchId;
                return (
                  <div key={b.id} className="nav-branch-group">
                    {open ? (
                      <NavLink className="nav-branch has-sub current" data-open to={`/branches/${b.id}/menu`} end>
                        <span>{b.nameEn}</span>
                        <span className="nav-caret" aria-hidden />
                      </NavLink>
                    ) : (
                      <NavLink className="nav-branch has-sub" data-open={false} to={`/branches/${b.id}/${scope === "branch" ? section || "menu" : "menu"}`} title={`Open the ${b.nameEn} branch`}>
                        <span>{b.nameEn}</span>
                        <span className="nav-caret" aria-hidden />
                      </NavLink>
                    )}
                    <NavSub open={open}>
                      <NavLink className="sub" to={`/branches/${b.id}/menu`}>Items &amp; Availability</NavLink>
                      <NavLink className="sub" to={`/branches/${b.id}/overrides`}>Overrides</NavLink>
                      <NavLink className="sub" to={`/branches/${b.id}/schedule`}>Menus &amp; Scheduling</NavLink>
                      <NavLink className="sub" to={`/branches/${b.id}/publish`}>Preview &amp; Publish</NavLink>
                      <NavLink className="sub" to={`/branches/${b.id}/qr`}>QR Codes &amp; Links</NavLink>
                      <NavLink className="sub" to={`/branches/${b.id}/history`}>Publishing History</NavLink>
                    </NavSub>
                  </div>
                );
              })}
            </>
          )}
          <p className="nav-heading">Organization</p>
          {can("analytics.view") && <NavLink to="/analytics">Analytics</NavLink>}
          {(can("access.grant") || can("roles.manage")) && <NavLink to="/team">Team &amp; Roles</NavLink>}
          <NavLink to="/approvals" className="has-count">Approvals<WaitingCount /></NavLink>
          {can("audit.view") && <NavLink to="/audit">Audit Log</NavLink>}
          {!me?.support && <NavLink to="/account">Your account</NavLink>}
          <button className="ghost signout" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
            Sign out
          </button>
        </nav>
        <main className="page">
          {brands.length === 0 ? (
            <Notice>You don't have access to any brand yet. Ask an Owner to add you.</Notice>
          ) : (
            <>
              {brand && scope !== "org" && <ScopeLine scope={scope} section={section} brandName={brand.nameEn} branchName={branch?.nameEn ?? ""} />}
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
      <MenuItem onClick={() => onPick(null)} hint={current === null ? "current" : undefined}>
        <strong>Master Catalog</strong>
        <small className="muted block">Defaults for every {brandName} branch</small>
      </MenuItem>
      <p className="eyebrow menu-heading">Branches · {branches.length}</p>
      {branches.length > 8 && <input type="search" className="menu-search" placeholder="Find a branch" value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Find a branch" />}
      <div className="menu-scroll">
        {shown.map((b) => (
          <MenuItem key={b.id} onClick={() => onPick(b.id)} hint={b.id === current ? "current" : undefined}>
            {b.nameEn}
          </MenuItem>
        ))}
        {!shown.length && <p className="muted menu-empty">No branch matches.</p>}
      </div>
    </div>
  );
}

/** One quiet line at the top of every brand or branch page: what this page changes, and for whom. */
function ScopeLine({ scope, section, brandName, branchName }: { scope: "master" | "branch"; section: string; brandName: string; branchName: string }) {
  if (scope === "branch")
    return (
      <p className="scope-line branch">
        <span className="eyebrow">Branch</span>
        Changes here affect {branchName} only. Names, descriptions and default prices come from the {brandName} Master Catalog.
      </p>
    );
  const master = (BRAND_SCOPE[section] ?? "Master Catalog") === "Master Catalog";
  return (
    <p className="scope-line master">
      <span className="eyebrow">{master ? "Master" : "Brand-wide"}</span>
      {master
        ? "Changes here become the default for every branch unless that branch has an override."
        : `Applies across ${brandName} branches. Each branch shows changes after it publishes.`}
    </p>
  );
}

/** Small line icons drawn in the text colour. */
export function Glyph({ name }: { name: "chevron" | "sidebar" | "more" | "grip" | "caret-right" | "caret-down" | "close" }) {
  const paths: Record<string, string> = {
    chevron: "M4 6l4 4 4-4",
    sidebar: "M2.5 3.5h11v9h-11zM6 3.5v9",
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
  return n ? <span className="nav-waiting" title={`${n} waiting for approval`}>{n}</span> : null;
}

/** Layout for platform admins (super admin console). */
export function ConsoleShell() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand-mark">Menu Manager</span>
        <span className="scope-static">Platform console</span>
        <span className="spacer" />
        <InboxLink />
        <span className="muted who">{me?.user.name || me?.user.email}</span>
      </header>
      <nav id="sidebar" className="sidebar" aria-label="Console">
        <NavLink to="/console" end>
          Organizations and Owners
        </NavLink>
        <NavLink to="/console/admins">Platform admins</NavLink>
        {me?.user.platformRole === "super_admin" && <NavLink to="/console/analytics">Analytics, all restaurants</NavLink>}
        {me?.user.platformRole === "super_admin" && <NavLink to="/console/operations">Running costs and reliability</NavLink>}
        <NavLink to="/account">Your account</NavLink>
        <button className="ghost signout" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
          Sign out
        </button>
      </nav>
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}
