import { Select } from "../Select";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, get, setSupportOrg, takeSupportEnded, type Organization, type Owner, type SupportAccess, type User } from "../api";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { Loading, Notice, ShareLink, dateTime, linkOf, useAction, useLoad } from "../ui";
import { locale, nm, t, tn, tr, tx } from "../i18n";

/**
 * Organizations whose Owners gave the signed-in admin temporary support access. Viewing switches this
 * browser tab to that organization's screens, read-only, until the admin goes back to the console.
 */
function SupportAccessList() {
  const { data, error } = useLoad(() => get<SupportAccess[]>("/platform/support"), []);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data?.length) return null;
  const view = (orgId: string) => {
    setSupportOrg(orgId);
    window.location.assign("/");
  };
  return (
    <section className="card stack">
      <h2>{t("Support access")}</h2>
      <p className="muted">{t("Owners gave you read-only access to these organizations. You can't change anything, and every page you open is recorded in their activity log.")}</p>
      <table className="table">
        <thead>
          <tr>
            <th>{t("Organization")}</th>
            <th>{t("Covers")}</th>
            <th>{t("Until")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.map((s) => (
            <tr key={s.id}>
              <td>
                <strong>{s.organizationName}</strong>
                {s.note && <small className="muted block">{s.note}</small>}
              </td>
              <td>{tr(s.scopeName ?? "")}</td>
              <td>{dateTime(s.expiresAt)}</td>
              <td className="actions">
                <button className="ghost" onClick={() => view(s.organizationId)}>
                  {t("View read-only")}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Platform console: organizations and their Owners (decisions D9–D12). Owners add everyone else. */
export function Organizations() {
  const { me } = useSession();
  const { data, error, reload } = useLoad(() => get<Organization[]>("/platform/organizations"), []);
  const [name, setName] = useState("");
  const [supportEnded] = useState(takeSupportEnded);
  const { busy, error: actionError, run } = useAction();

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("POST", "/platform/organizations", { name }))) {
      setName("");
      await reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Organizations")}</h1>
          <p className="muted">{t("Set up restaurant groups and their Owners. Owners then add their own teams.")}</p>
        </div>
      </div>
      {me && !me.user.twoStep && (
        <Notice kind="warning">
          {tx("Your account can create organizations and Owners. Protect it with {link}.", { link: <Link to="/account">{t("two-step sign-in")}</Link> })}
        </Notice>
      )}
      {supportEnded && <Notice kind="warning">{t("Your support access to that organization has ended (it expired or its Owner revoked it), so you're back in the console.")}</Notice>}
      <SupportAccessList />
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        <Loading />
      ) : (
        <ul className="request-list">
          {data.map((o) => (
            <li key={o.id} className="card">
              <Link to={`/console/organizations/${o.id}`} className="request-link">
                <strong>
                  {o.name} {o.status === "suspended" && <span className="pill warn">{t("Suspended")}</span>} {o.deletionScheduledFor && o.status === "suspended" && <span className="pill warn">{t("Deletion scheduled")}</span>}{" "}
                  {o.status === "deleted" && <span className="pill">{t("Deleted")}</span>}
                </strong>
                <span className="muted">{o.brands.map((b) => nm(b)).join(t(", ")) || t("No brands yet")}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <form className="card stack" onSubmit={create}>
        <h2>{t("New organization")}</h2>
        <label>
          {t("Name")}
          <input value={name} onChange={(e) => setName(e.target.value)} required placeholder={t("For example: TFG & Mabroom")} />
        </label>
        <Notice kind="error">{actionError}</Notice>
        <button className="primary" disabled={busy}>
          {t("Create organization")}
        </button>
      </form>
    </>
  );
}

interface OrgDetail extends Omit<Organization, "brands"> {
  suspendedByName: string | null;
  deletionRequestedByName: string | null;
  brands: { id: string; nameEn: string; nameAr: string; slug: string; branches: { id: string; nameEn: string }[] }[];
  owners: Owner[];
}

export function OrganizationDetail() {
  const ask = useConfirm();
  const { orgId } = useParams();
  const { me } = useSession();
  const isSuper = me?.user.platformRole === "super_admin";
  const { data, error, reload } = useLoad(() => get<OrgDetail>(`/platform/organizations/${orgId}`), [orgId]);
  const [suspension, setSuspension] = useState({ reason: "", hideMenu: false });
  const [message, setMessage] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const action = useAction();
  const [owner, setOwner] = useState({ email: "", name: "", brandIds: [] as string[] });
  const [brand, setBrand] = useState({ nameEn: "", nameAr: "", slug: "" });

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setMessage(null);
    setLink(null);
    const r = await action.run(fn);
    if (r) {
      const shared = linkOf(r);
      setLink(shared);
      if (!shared) setMessage(msg);
      await reload();
    }
  };

  /**
   * Removing or disabling the last Owner of all brands is refused. A super admin is shown the reason and
   * may confirm an override, which the server records in the audit log.
   */
  const ownerAct = (method: string, path: string, msg: string) =>
    act(async () => {
      try {
        return await api(method, path);
      } catch (e) {
        if (isSuper && e instanceof ApiError && e.status === 409 && (await ask({ title: t("Override and do it anyway?"), body: t("{reason} The organization will have no Owner of all brands.", { reason: tr(e.message) }), confirmLabel: t("Override|verb"), danger: true }))) {
          return await api(method, path, { force: true });
        }
        throw e;
      }
    }, msg);

  const suspend = async (e: FormEvent) => {
    e.preventDefault();
    if (!(await ask({ title: t("Suspend {name}?", { name: data.name }), body: t("Everyone in this organization loses dashboard access until it is reactivated."), confirmLabel: t("Suspend"), danger: true }))) return;
    void act(() => api("POST", `/platform/organizations/${orgId}/suspend`, suspension), t("Organization suspended. Its people are refused from their next request.")).then(() =>
      setSuspension({ reason: "", hideMenu: false }),
    );
  };

  const reactivate = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api("POST", `/platform/organizations/${orgId}/reactivate`, { reason: suspension.reason }), t("Organization reactivated. Its people have access again.")).then(() =>
      setSuspension({ reason: "", hideMenu: false }),
    );
  };

  const addOwner = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api("POST", `/platform/organizations/${orgId}/owners`, owner), t("{email} is an Owner. They've been emailed an invitation if they're new.", { email: owner.email })).then(() =>
      setOwner({ email: "", name: "", brandIds: [] }),
    );
  };

  const addBrand = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api("POST", `/platform/organizations/${orgId}/brands`, brand), t("{name} created. Its Owners fill in the catalog.", { name: nm(brand) })).then(() => setBrand({ nameEn: "", nameAr: "", slug: "" }));
  };

  if (data.status === "deleted") {
    return (
      <>
        <div className="page-head">
          <div>
            <p>
              <Link to="/console">{t("← Organizations")}</Link>
            </p>
            <h1>
              {data.name} <span className="pill">{t("Deleted")}</span>
            </h1>
          </div>
        </div>
        <section className="card stack">
          <p>
            {data.purgedAt
              ? data.deletionRequestedByName
                ? t("Deleted on {date}, as requested by {name}.", { date: dateTime(data.purgedAt), name: data.deletionRequestedByName })
                : t("Deleted on {date}.", { date: dateTime(data.purgedAt) })
              : data.deletionRequestedByName
                ? t("Deleted, as requested by {name}.", { name: data.deletionRequestedByName })
                : t("Deleted.")}{" "}
            {t("All of its data, people and activity log were removed; only this record remains.")}
          </p>
        </section>
      </>
    );
  }

  const scopeText = (o: Owner) => (o.scope === "all_brands" ? t("All brands") : o.scope.map((id) => nm(data.brands.find((b) => b.id === id)) || t("A brand")).join(t(", ")));

  return (
    <>
      <div className="page-head">
        <div>
          <p>
            <Link to="/console">{t("← Organizations")}</Link>
          </p>
          <h1>
            {data.name} {data.status === "suspended" && <span className="pill warn">{t("Suspended")}</span>}
          </h1>
        </div>
      </div>
      <Notice kind="success">{message}</Notice>
      <ShareLink link={link} />
      <Notice kind="error">{action.error}</Notice>
      <section className="card stack">
        <h2>{t("Access")}</h2>
        {data.status === "suspended" ? (
          <>
            <Notice kind="warning">
              {data.suspendedAt
                ? data.suspendedByName
                  ? t("Suspended on {date} by {name}.", { date: new Date(data.suspendedAt).toLocaleString(locale()), name: data.suspendedByName })
                  : t("Suspended on {date}.", { date: new Date(data.suspendedAt).toLocaleString(locale()) })
                : data.suspendedByName
                  ? t("Suspended by {name}.", { name: data.suspendedByName })
                  : t("Suspended.")}{" "}
              {t("Reason: {reason}", { reason: data.suspensionReason ?? "" })}
            </Notice>
            <p className="muted">
              {data.suspensionHidesMenu ? t("Public menu: to be taken offline (the guest menu doesn't act on this yet).") : t("Public menu: stays online.")}{" "}
              {t("Nobody in this organization can use the dashboard.")}
            </p>
            {data.deletionScheduledFor ? (
              <p className="muted">{t("It can't be reactivated while its deletion is scheduled. A super admin must cancel the deletion first.")}</p>
            ) : (
            <form className="stack" onSubmit={reactivate}>
              <label>
                {t("Reason for reactivating")}
                <textarea value={suspension.reason} onChange={(e) => setSuspension({ ...suspension, reason: e.target.value })} required rows={2} />
              </label>
              <button className="primary" disabled={action.busy}>
                {t("Reactivate organization")}
              </button>
            </form>
            )}
          </>
        ) : (
          <form className="stack" onSubmit={(e) => void suspend(e)}>
            <p className="muted">{t("Active. Suspending refuses every person in this organization from their next request; their sessions come back if you reactivate.")}</p>
            <label>
              {t("Reason for suspending")}
              <textarea value={suspension.reason} onChange={(e) => setSuspension({ ...suspension, reason: e.target.value })} required rows={2} />
            </label>
            <label className="check">
              <input type="checkbox" checked={suspension.hideMenu} onChange={(e) => setSuspension({ ...suspension, hideMenu: e.target.checked })} />
              {t("Also take the public menu offline")}
            </label>
            <button className="danger" disabled={action.busy}>
              {t("Suspend organization")}
            </button>
          </form>
        )}
      </section>
      {isSuper && data.status === "suspended" && <DeleteOrganization org={data} onChanged={reload} />}
      <ModulesCard orgId={orgId!} />
      <section className="card">
        <h2>{t("Owners")}</h2>
        {data.owners.length === 0 ? (
          <p className="muted">{t("No Owners yet.")}</p>
        ) : (
          <table className="table">
            <tbody>
              {data.owners.map((o) => (
                <tr key={o.user.id}>
                  <td>
                    <strong>{o.user.name || o.user.email}</strong>
                    <small className="muted block">{o.user.email}</small>
                    {o.user.status !== "active" && <span className="pill warn">{o.user.status === "invited" ? t("Invited") : t("Disabled")}</span>}
                  </td>
                  <td>{scopeText(o)}</td>
                  <td className="actions">
                    {o.user.status === "invited" && (
                      <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/resend-invite`), t("Invitation sent again."))}>
                        {t("Resend invite")}
                      </button>
                    )}
                    {o.user.status === "active" && (
                      <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/send-reset`), t("Password reset link sent."))}>
                        {t("Send password reset")}
                      </button>
                    )}
                    {o.user.twoStep && (
                      <button className="ghost" onClick={async () => (await ask({ title: t("Turn off two-step sign-in for {email}?", { email: o.user.email }), body: t("For a lost phone. They're signed out everywhere and can set it up again after signing in."), confirmLabel: t("Turn off"), danger: true })) && void act(() => api("POST", `/platform/users/${o.user.id}/two-step/reset`), t("Two-step sign-in turned off."))}>
                        {t("Turn off two-step…")}
                      </button>
                    )}
                    <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/sign-out`), t("Signed out on every device."))}>
                      {t("Sign out everywhere")}
                    </button>
                    {o.user.status === "disabled" ? (
                      <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/enable`), t("Account enabled."))}>
                        {t("Enable")}
                      </button>
                    ) : (
                      <button className="ghost danger" onClick={async () => (await ask({ title: t("Disable {email}?", { email: o.user.email }), confirmLabel: t("Disable"), danger: true })) && void ownerAct("POST", `/platform/users/${o.user.id}/disable`, t("Account disabled."))}>
                        {t("Disable")}
                      </button>
                    )}
                    <button className="ghost danger" onClick={async () => (await ask({ title: t("Remove Owner access from {email}?", { email: o.user.email }), confirmLabel: t("Remove"), danger: true })) && void ownerAct("DELETE", `/platform/organizations/${orgId}/owners/${o.user.id}`, t("Owner access removed."))}>
                      {t("Remove")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form className="stack" onSubmit={addOwner}>
          <h3>{t("Add an Owner")}</h3>
          <div className="grid-2">
            <label>
              {t("Email")}
              <input type="email" value={owner.email} onChange={(e) => setOwner({ ...owner, email: e.target.value })} required />
            </label>
            <label>
              {t("Name")}
              <input value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} />
            </label>
          </div>
          <fieldset>
            <legend>{t("Brands (none ticked = all brands)")}</legend>
            {data.brands.map((b) => (
              <label key={b.id} className="check">
                <input
                  type="checkbox"
                  checked={owner.brandIds.includes(b.id)}
                  onChange={(e) => setOwner({ ...owner, brandIds: e.target.checked ? [...owner.brandIds, b.id] : owner.brandIds.filter((x) => x !== b.id) })}
                />
                {nm(b)}
              </label>
            ))}
          </fieldset>
          <button className="primary" disabled={action.busy}>
            {t("Add Owner and send invitation")}
          </button>
        </form>
      </section>
      <section className="card">
        <h2>{t("Brands")}</h2>
        <ul>
          {data.brands.map((b) => (
            <li key={b.id}>
              <strong>{b.nameEn}</strong> <span dir="rtl">{b.nameAr}</span> <span className="muted">· {tn(b.branches.length, "{n} branch", "{n} branches")}</span>
            </li>
          ))}
        </ul>
        <form className="stack" onSubmit={addBrand}>
          <h3>{t("Add a brand")}</h3>
          <div className="grid-3">
            <label>
              {t("Name (English)")}
              <input value={brand.nameEn} onChange={(e) => setBrand({ ...brand, nameEn: e.target.value })} required />
            </label>
            <label>
              الاسم (عربي)
              <input dir="rtl" value={brand.nameAr} onChange={(e) => setBrand({ ...brand, nameAr: e.target.value })} required />
            </label>
            <label>
              {t("Short web name")}
              <input value={brand.slug} onChange={(e) => setBrand({ ...brand, slug: e.target.value })} required pattern="[a-z0-9-]+" placeholder="seekh-mashwy" />
            </label>
          </div>
          <button disabled={action.busy}>{t("Create brand")}</button>
        </form>
      </section>
    </>
  );
}

/**
 * Deleting an organization (super admins only, once it is suspended). Offers the full export first,
 * asks for the exact name and a reason, and only schedules the purge: everything is removed 7 days
 * later, and until then the deletion can be cancelled.
 */
/**
 * Crumb modules the organization has. Switching one on gives its Owners every permission of that
 * module and adds the module's starter roles (Crumb Dispatch: Dispatcher, Dispatch supervisor) to
 * Team & Roles; switching it off takes the permissions off the Owner role.
 */
function ModulesCard({ orgId }: { orgId: string }) {
  const ask = useConfirm();
  const { data, error, reload } = useLoad(() => get<{ modules: string[] }>(`/platform/organizations/${orgId}/modules`), [orgId]);
  const action = useAction();
  const [message, setMessage] = useState<string | null>(null);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;
  const modules = [
    {
      key: "dispatch",
      name: t("Crumb Dispatch"),
      about: t("Delivery dispatch, the driver app and customer tracking. Owners get every dispatch permission while it is on."),
      offTitle: t("Switch off Crumb Dispatch?"),
      offBody: t("Its Owners lose the dispatch permissions and nobody can use dispatch until it is switched on again."),
      offDone: t("Crumb Dispatch switched off."),
      onDone: t("Crumb Dispatch switched on. Its Owners have every dispatch permission, and the Dispatcher roles are in Team & Roles."),
    },
    {
      key: "loyalty",
      name: t("Crumb Loyalty"),
      about: t("XP, levels, tokens and day streaks for guests, earned on delivered and completed orders by phone number. Owners set it up under Loyalty."),
      offTitle: t("Switch off Crumb Loyalty?"),
      offBody: t("Its Owners lose the loyalty settings, orders stop earning and the app hides rewards. Guests keep what they have."),
      offDone: t("Crumb Loyalty switched off."),
      onDone: t("Crumb Loyalty switched on. Its Owners can set it up under Loyalty; nothing earns until they switch the program on."),
    },
  ];
  const toggle = async (m: (typeof modules)[number]) => {
    setMessage(null);
    const on = data.modules.includes(m.key);
    if (on && !(await ask({ title: m.offTitle, body: m.offBody, confirmLabel: t("Switch off"), danger: true }))) return;
    if (await action.run(() => api("PUT", `/platform/organizations/${orgId}/modules/${m.key}`, { active: !on }))) {
      setMessage(on ? m.offDone : m.onDone);
      await reload();
    }
  };
  return (
    <section className="card stack">
      <h2>{t("Crumb modules")}</h2>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      <p className="muted">{t("Crumb Menu is always on.")}</p>
      {modules.map((m) => {
        const on = data.modules.includes(m.key);
        return (
          <div key={m.key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <strong>{m.name}</strong> {on ? <span className="pill">{t("On")}</span> : <span className="pill warn">{t("Off")}</span>}
              <small className="muted block">{m.about}</small>
            </div>
            <button className={on ? "ghost danger" : "primary"} disabled={action.busy} onClick={() => void toggle(m)}>
              {on ? t("Switch off") : t("Switch on")}
            </button>
          </div>
        );
      })}
    </section>
  );
}

function DeleteOrganization({ org, onChanged }: { org: OrgDetail; onChanged: () => Promise<unknown> }) {
  const ask = useConfirm();
  const [form, setForm] = useState({ confirmName: "", reason: "" });
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();
  const exportLink = (
    <a className="button ghost" href={`/api/platform/organizations/${org.id}/export`} download>
      {t("Download export")}
    </a>
  );

  const schedule = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!(await ask({ title: t("Schedule {name} for permanent deletion?", { name: org.name }), body: t("Everything is removed in 7 days unless you cancel before then."), confirmLabel: t("Schedule deletion"), danger: true }))) return;
    if (await action.run(() => api("POST", `/platform/organizations/${org.id}/deletion`, form))) {
      setForm({ confirmName: "", reason: "" });
      setMessage(t("Deletion scheduled. The Owners have been told."));
      await onChanged();
    }
  };

  const cancel = async () => {
    setMessage(null);
    if (await action.run(() => api("DELETE", `/platform/organizations/${org.id}/deletion`))) {
      setMessage(t("Deletion cancelled. The organization stays suspended."));
      await onChanged();
    }
  };

  return (
    <section className="card stack">
      <h2>{t("Delete organization")}</h2>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      {org.deletionScheduledFor ? (
        <>
          <Notice kind="warning">
            {org.deletionRequestedByName
              ? t("Everything in this organization will be permanently deleted on {date} (requested by {name}).", { date: dateTime(org.deletionScheduledFor), name: org.deletionRequestedByName })
              : t("Everything in this organization will be permanently deleted on {date}.", { date: dateTime(org.deletionScheduledFor) })}{" "}
            {t("Reason: {reason}", { reason: org.deletionReason ?? "" })}
          </Notice>
          <p className="muted">{t("Until then you can cancel. After that it can't be undone. Download the export now if anyone may need the data.")}</p>
          <div className="actions">
            {exportLink}
            <button className="primary" onClick={() => void cancel()} disabled={action.busy}>
              {t("Cancel deletion")}
            </button>
          </div>
        </>
      ) : (
        <form className="stack" onSubmit={schedule}>
          <Notice kind="warning">
            {t(
              "Deleting removes everything this organization has: brands, branches, menus, prices, promotions, designs, QR codes, publish history, approvals, every person's account and its activity log. The public menus go offline. It happens 7 days after you schedule it; until then you can cancel, but after that it can't be undone.",
            )}
          </Notice>
          <div>
            {exportLink}
            <small className="muted block">{t("One JSON file with all of the organization's data. Download it first if anyone may need a copy.")}</small>
          </div>
          <label>
            {tx("Type the organization's name, {name}, to confirm", { name: <strong>{org.name}</strong> })}
            <input value={form.confirmName} onChange={(e) => setForm({ ...form, confirmName: e.target.value })} required autoComplete="off" />
          </label>
          <label>
            {t("Reason for deleting")}
            <textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required rows={2} />
          </label>
          <button className="danger" disabled={action.busy || form.confirmName !== org.name || !form.reason.trim()}>
            {t("Schedule deletion in 7 days")}
          </button>
        </form>
      )}
    </section>
  );
}

export function Admins() {
  const ask = useConfirm();
  const { me } = useSession();
  const isSuper = me?.user.platformRole === "super_admin";
  const { data, error, reload } = useLoad(() => get<User[]>("/platform/admins"), []);
  const [form, setForm] = useState({ email: "", name: "", platformRole: "platform_admin" as "platform_admin" | "super_admin" });
  const [message, setMessage] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const action = useAction();

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setLink(null);
    const r = await action.run(() => api("POST", "/platform/admins", form));
    if (r) {
      setLink(linkOf(r));
      setMessage(linkOf(r) ? t("{email} added.", { email: form.email }) : t("{email} added and invited.", { email: form.email }));
      setForm({ email: "", name: "", platformRole: "platform_admin" });
      await reload();
    }
  };

  const remove = async (u: User) => {
    if (!(await ask({ title: t("Remove {email}?", { email: u.email }), body: t("Their account is disabled."), confirmLabel: t("Remove admin"), danger: true }))) return;
    setLink(null);
    if (await action.run(() => api("DELETE", `/platform/admins/${u.id}`))) {
      setMessage(t("Admin removed."));
      await reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Platform admins")}</h1>
          <p className="muted">{t("Super admins create Owners and see analytics across all restaurants. They can't edit menus.")}</p>
        </div>
      </div>
      <Notice kind="success">{message}</Notice>
      <ShareLink link={link} />
      <Notice kind="error">{error ?? action.error}</Notice>
      {!data ? (
        <Loading />
      ) : (
        <table className="table card">
          <tbody>
            {data.map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.name || u.email}</strong>
                  <small className="muted block">{u.email}</small>
                </td>
                <td>{u.platformRole === "super_admin" ? t("Super admin") : t("Platform admin")}</td>
                <td>{u.status === "active" ? "" : <span className="pill">{u.status === "invited" ? t("Invited") : u.status === "disabled" ? t("Disabled") : u.status}</span>}</td>
                <td className="actions">
                  {isSuper && u.id !== me?.user.id && u.status !== "disabled" && (
                    <button className="ghost danger" onClick={() => void remove(u)}>
                      {t("Remove")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {isSuper && (
        <form className="card stack" onSubmit={add}>
          <h2>{t("Add an admin")}</h2>
          <div className="grid-3">
            <label>
              {t("Email")}
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
            </label>
            <label>
              {t("Name")}
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              {t("Kind")}
              <Select value={form.platformRole} onChange={(e) => setForm({ ...form, platformRole: e.target.value as typeof form.platformRole })}>
                <option value="platform_admin">{t("Platform admin")}</option>
                <option value="super_admin">{t("Super admin")}</option>
              </Select>
            </label>
          </div>
          <button className="primary" disabled={action.busy}>
            {t("Add and send invitation")}
          </button>
        </form>
      )}
    </>
  );
}
