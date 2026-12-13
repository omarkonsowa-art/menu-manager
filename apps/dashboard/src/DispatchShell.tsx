import { Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { get, type Branch, type Brand } from "./api";
import { useSession } from "./session";
import { OrgContext, useOrg } from "./Shell";
import { Loading, MenuItem, Notice, Popover, useLoad } from "./ui";
import { LangSwitch, nm, t } from "./i18n";
import { adminUrl } from "./hosts";

/** "Omar" from "Omar Konsowa", for the user's menu button. */
const firstName = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] ?? "";

/** The branch the console last showed on this device. */
const REMEMBER = "crumb-dispatch:branch";

function remembered(): string | null {
  try {
    return localStorage.getItem(REMEMBER);
  } catch {
    return null;
  }
}

/**
 * Layout of the Dispatcher Console on its own address (dispatch.crumblabs.app): a short top bar with the
 * operation on screen (brand, then branch), the language, Crumb Control (the dashboard) and the user's
 * menu, and nothing else, since dispatchers work one branch's queue at a time. Users, staff and
 * permissions are managed on the dashboard, reached from the user's menu.
 */
export function DispatchShell() {
  const { me, can, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { branchId } = useParams();
  const { data, error, reload } = useLoad(async () => {
    const brands = await get<Brand[]>("/brands");
    const lists = await Promise.all(brands.map((b) => get<Branch[]>(`/brands/${b.id}/branches`)));
    return { brands, branches: lists.flat() };
  }, []);
  const out = () => void signOut().then(() => navigate("/sign-in"));
  const dashboard = (
    <a className="button ghost" href={adminUrl("/")}>
      {t("Crumb Control")}
    </a>
  );

  if (me?.user.kind === "platform" || me?.organizationSuspended || !can("dispatch.view"))
    return (
      <main className="page stack">
        <Notice kind={me?.organizationSuspended ? "error" : "info"}>
          {me?.user.kind === "platform"
            ? t("The Dispatcher Console is for restaurant teams. Platform admins work from the dashboard.")
            : me?.organizationSuspended
              ? t("Your organization's access has been suspended by the platform. Contact support to restore it.")
              : t("Your account can't use the Dispatcher Console yet. Ask a manager to give you dispatch access on the dashboard.")}
        </Notice>
        <p className="row-end">
          {dashboard}
          <button className="ghost" onClick={out}>
            {t("Sign out")}
          </button>
        </p>
      </main>
    );
  if (error) return <main className="page"><Notice kind="error">{error}</Notice></main>;
  if (!data) return <main className="page"><Loading /></main>;

  const { brands, branches } = data;
  if (branchId && branches.some((b) => b.id === branchId)) {
    try {
      localStorage.setItem(REMEMBER, branchId);
    } catch {
      /* private mode: nothing to remember */
    }
  }
  const current = branches.find((b) => b.id === branchId);
  // Switching branch keeps the page: Drivers at one branch goes to Drivers at the next.
  const section = location.pathname.split("/").slice(3).join("/");
  const go = (id: string) => navigate(`/branches/${id}${section ? `/${section}` : ""}`);
  // Branches of the brand on screen; before one is chosen, all of them.
  const inBrand = current ? branches.filter((b) => b.brandId === current.brandId) : branches;

  return (
    <OrgContext.Provider value={{ brands, branches, reload }}>
      <div className="dispatch-shell">
        <header className="topbar">
          <span className="brand-mark">{t("Crumb Dispatch")}</span>
          {brands.length > 1 && (
            <select
              aria-label={t("Brand")}
              value={current?.brandId ?? ""}
              onChange={(e) => {
                const first = branches.find((b) => b.brandId === e.target.value);
                if (first) go(first.id);
              }}
            >
              {!current && <option value="" />}
              {brands
                .filter((b) => branches.some((x) => x.brandId === b.id))
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {nm(b)}
                  </option>
                ))}
            </select>
          )}
          {inBrand.length > 1 && (
            <select aria-label={t("Branch")} value={branchId ?? ""} onChange={(e) => go(e.target.value)}>
              {!current && <option value="" />}
              {inBrand.map((b) => (
                <option key={b.id} value={b.id}>
                  {nm(b)}
                </option>
              ))}
            </select>
          )}
          {current && (
            <nav className="dispatch-nav" aria-label={t("Dispatch pages")}>
              <NavLink to={`/branches/${current.id}`} end>
                {t("Live")}
              </NavLink>
              <NavLink to={`/branches/${current.id}/drivers`}>{t("Drivers")}</NavLink>
              <NavLink to={`/branches/${current.id}/cod`}>{t("COD")}</NavLink>
              <NavLink to={`/branches/${current.id}/orders`} end>
                {t("Orders")}
              </NavLink>
              {can("orders.take") && <NavLink to={`/branches/${current.id}/orders/new`}>{t("New order")}</NavLink>}
              <NavLink to={`/branches/${current.id}/zones`}>{t("Zones")}</NavLink>
              {can("orders.prepare") && <NavLink to={`/branches/${current.id}/board`}>{t("Incoming orders")}</NavLink>}
            </nav>
          )}
          <span className="spacer" />
          <LangSwitch />
          {dashboard}
          <Popover label={<span className="who">{firstName(me?.user.name) || me?.user.email}</span>} className="ghost user-menu" title={t("Your account")} align="end">
            {(close) => (
              <div role="menu">
                <p className="eyebrow menu-heading">{me?.user.name || me?.user.email}</p>
                <MenuItem onClick={() => window.location.assign(adminUrl("/account"))}>{t("Your account")}</MenuItem>
                {(can("access.grant") || can("roles.manage")) && <MenuItem onClick={() => window.location.assign(adminUrl("/team"))}>{t("Team & Roles")}</MenuItem>}
                <MenuItem
                  onClick={() => {
                    close();
                    out();
                  }}
                >
                  {t("Sign out")}
                </MenuItem>
              </div>
            )}
          </Popover>
        </header>
        <main className="page">
          <Outlet />
        </main>
      </div>
    </OrgContext.Provider>
  );
}

/** The console's front page: the branch used last on this device, or the first one. */
export function DispatchHome() {
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === remembered()) ?? branches[0];
  if (branch) return <Navigate to={`/branches/${branch.id}`} replace />;
  return <Notice>{t("No branches yet. Branches are added on the dashboard.")}</Notice>;
}
