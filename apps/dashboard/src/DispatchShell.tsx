import { Navigate, Outlet, useNavigate, useParams } from "react-router";
import { get, type Branch, type Brand } from "./api";
import { useSession } from "./session";
import { OrgContext, useOrg } from "./Shell";
import { Loading, Notice, useLoad } from "./ui";
import { LangSwitch, nm, t } from "./i18n";
import { adminUrl } from "./hosts";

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
 * Layout of the Dispatcher Console on its own address (dispatch.crumblabs.app): a top bar with the
 * operation on screen (brand, then branch) and nothing else, since dispatchers work one branch's queue at a time. Users, staff and
 * permissions are managed on the dashboard, linked from here.
 */
export function DispatchShell() {
  const { me, can, signOut } = useSession();
  const navigate = useNavigate();
  const { branchId } = useParams();
  const { data, error, reload } = useLoad(async () => {
    const brands = await get<Brand[]>("/brands");
    const lists = await Promise.all(brands.map((b) => get<Branch[]>(`/brands/${b.id}/branches`)));
    return { brands, branches: lists.flat() };
  }, []);
  const out = () => void signOut().then(() => navigate("/sign-in"));
  const dashboard = (
    <a className="button ghost" href={adminUrl("/")}>
      {t("Open the dashboard")}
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
                if (first) navigate(`/branches/${first.id}`);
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
            <select aria-label={t("Branch")} value={branchId ?? ""} onChange={(e) => navigate(`/branches/${e.target.value}`)}>
              {!current && <option value="" />}
              {inBrand.map((b) => (
                <option key={b.id} value={b.id}>
                  {nm(b)}
                </option>
              ))}
            </select>
          )}
          <span className="spacer" />
          <LangSwitch />
          {(can("access.grant") || can("roles.manage")) && (
            <a className="button ghost" href={adminUrl("/team")}>
              {t("Team & Roles")}
            </a>
          )}
          {dashboard}
          <span className="muted who">{me?.user.name || me?.user.email}</span>
          <button className="ghost" onClick={out}>
            {t("Sign out")}
          </button>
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
