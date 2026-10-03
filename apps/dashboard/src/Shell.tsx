import { createContext, useContext, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { get, setSupportOrg, type Branch, type Brand } from "./api";
import { useSession } from "./session";
import { Loading, Notice, dateTime, useLoad } from "./ui";
import { InboxLink } from "./pages/Notifications";

interface Org {
  brands: Brand[];
  branches: Branch[];
  reload: () => Promise<void>;
}

const OrgContext = createContext<Org | null>(null);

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

/** Layout for restaurant people: brand and branch switcher, navigation shown by what the person can do. */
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

  /** Switching brand or branch keeps you on the same kind of screen. */
  const switchTo = (nextBrandId: string, nextBranchId?: string) => {
    const nb = nextBranchId ?? branches.find((b) => b.brandId === nextBrandId)?.id;
    const section = location.pathname.split("/")[3] ?? "";
    if (location.pathname.startsWith("/branches/") && nb) navigate(`/branches/${nb}/${section || "menu"}`);
    else if (location.pathname.startsWith("/brands/")) navigate(`/brands/${nextBrandId}/${section || "catalog"}`);
    else navigate(nb ? `/branches/${nb}/menu` : `/brands/${nextBrandId}/catalog`);
  };

  return (
    <OrgContext.Provider value={{ brands, branches, reload }}>
      <div className="shell">
        <header className="topbar">
          <button className="ghost menu-toggle" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-controls="sidebar">
            Menu
          </button>
          <span className="brand-mark">Menu Manager</span>
          <span className="spacer" />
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
          {brands.length > 0 && (
            <div className="place">
              <label>
                Brand
                <select value={brandId ?? ""} onChange={(e) => switchTo(e.target.value)}>
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.nameEn}
                    </option>
                  ))}
                </select>
              </label>
              {brandBranches.length > 0 && (
                <label>
                  Branch
                  <select value={branchId ?? ""} onChange={(e) => switchTo(brandId!, e.target.value)}>
                    {brandBranches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.nameEn}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {brand && (
            <>
              <p className="nav-heading">{brand.nameEn}</p>
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/catalog`}>Catalog and master prices</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/menus`}>Menus</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/offers`}>Offers</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/design`}>Design</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/banners`}>Banners</NavLink>}
              {can("import.run") && <NavLink to={`/brands/${brand.id}/import`}>Import a menu</NavLink>}
              {(can("price.edit") || can("branch.assign") || can("branch.price.edit") || can("availability.submit") || can("availability.publish")) && <NavLink to={`/brands/${brand.id}/bulk`}>Change many at once</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/branches`}>Branches</NavLink>}
              {can("publish") && <NavLink to={`/brands/${brand.id}/publish`}>Publish branches together</NavLink>}
              {can("catalog.view") && <NavLink to={`/brands/${brand.id}/history`}>Catalog history</NavLink>}
            </>
          )}
          {branchId && (
            <>
              <p className="nav-heading">{branches.find((b) => b.id === branchId)?.nameEn}</p>
              <NavLink to={`/branches/${branchId}/menu`}>Dishes, prices and sold out</NavLink>
              <NavLink to={`/branches/${branchId}/schedule`}>Menus and hours</NavLink>
              <NavLink to={`/branches/${branchId}/publish`}>Preview and publish</NavLink>
              <NavLink to={`/branches/${branchId}/qr`}>QR codes</NavLink>
              <NavLink to={`/branches/${branchId}/history`}>Version history</NavLink>
            </>
          )}
          <p className="nav-heading">Organization</p>
          <NavLink to="/approvals">Approvals</NavLink>
          {(can("access.grant") || can("roles.manage")) && <NavLink to="/team">Team</NavLink>}
          {can("analytics.view") && <NavLink to="/analytics">Analytics</NavLink>}
          {can("audit.view") && <NavLink to="/audit">Activity log</NavLink>}
          {!me?.support && <NavLink to="/account">Your account</NavLink>}
          <button className="ghost signout" onClick={() => void signOut().then(() => navigate("/sign-in"))}>
            Sign out
          </button>
        </nav>
        <main className="page">
          {brands.length === 0 ? <Notice>You don't have access to any brand yet. Ask an Owner to add you.</Notice> : <Outlet context={{ brandId, branchId }} />}
        </main>
      </div>
    </OrgContext.Provider>
  );
}

/** Layout for platform admins (super admin console). */
export function ConsoleShell() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand-mark">Menu Manager · Platform console</span>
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
