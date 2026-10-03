import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, get, setSupportOrg, takeSupportEnded, type Organization, type Owner, type SupportAccess, type User } from "../api";
import { useSession } from "../session";
import { Loading, Notice, dateTime, useAction, useLoad } from "../ui";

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
      <h2>Support access</h2>
      <p className="muted">Owners gave you read-only access to these organizations. You can't change anything, and every page you open is recorded in their activity log.</p>
      <table className="table">
        <thead>
          <tr>
            <th>Organization</th>
            <th>Covers</th>
            <th>Until</th>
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
              <td>{s.scopeName}</td>
              <td>{dateTime(s.expiresAt)}</td>
              <td className="actions">
                <button className="ghost" onClick={() => view(s.organizationId)}>
                  View read-only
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
          <h1>Organizations</h1>
          <p className="muted">Set up restaurant groups and their Owners. Owners then add their own teams.</p>
        </div>
      </div>
      {supportEnded && <Notice kind="warning">Your support access to that organization has ended (it expired or its Owner revoked it), so you're back in the console.</Notice>}
      <SupportAccessList />
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        <Loading />
      ) : (
        <ul className="request-list">
          {data.map((o) => (
            <li key={o.id} className="card">
              <Link to={`/console/organizations/${o.id}`} className="request-link">
                <strong>{o.name}</strong>
                <span className="muted">{o.brands.map((b) => b.nameEn).join(", ") || "No brands yet"}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <form className="card stack" onSubmit={create}>
        <h2>New organization</h2>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="For example: TFG & Mabroom" />
        </label>
        <Notice kind="error">{actionError}</Notice>
        <button className="primary" disabled={busy}>
          Create organization
        </button>
      </form>
    </>
  );
}

interface OrgDetail {
  id: string;
  name: string;
  brands: { id: string; nameEn: string; nameAr: string; slug: string; branches: { id: string; nameEn: string }[] }[];
  owners: Owner[];
}

export function OrganizationDetail() {
  const { orgId } = useParams();
  const { data, error, reload } = useLoad(() => get<OrgDetail>(`/platform/organizations/${orgId}`), [orgId]);
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();
  const [owner, setOwner] = useState({ email: "", name: "", brandIds: [] as string[] });
  const [brand, setBrand] = useState({ nameEn: "", nameAr: "", slug: "" });

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setMessage(null);
    if (await action.run(fn)) {
      setMessage(msg);
      await reload();
    }
  };

  const addOwner = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api("POST", `/platform/organizations/${orgId}/owners`, owner), `${owner.email} is an Owner. They've been emailed an invitation if they're new.`).then(() =>
      setOwner({ email: "", name: "", brandIds: [] }),
    );
  };

  const addBrand = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api("POST", `/platform/organizations/${orgId}/brands`, brand), `${brand.nameEn} created. Its Owners fill in the catalog.`).then(() => setBrand({ nameEn: "", nameAr: "", slug: "" }));
  };

  const scopeText = (o: Owner) => (o.scope === "all_brands" ? "All brands" : o.scope.map((id) => data.brands.find((b) => b.id === id)?.nameEn ?? "A brand").join(", "));

  return (
    <>
      <div className="page-head">
        <div>
          <p>
            <Link to="/console">← Organizations</Link>
          </p>
          <h1>{data.name}</h1>
        </div>
      </div>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      <section className="card">
        <h2>Owners</h2>
        {data.owners.length === 0 ? (
          <p className="muted">No Owners yet.</p>
        ) : (
          <table className="table">
            <tbody>
              {data.owners.map((o) => (
                <tr key={o.user.id}>
                  <td>
                    <strong>{o.user.name || o.user.email}</strong>
                    <small className="muted block">{o.user.email}</small>
                    {o.user.status !== "active" && <span className="pill warn">{o.user.status === "invited" ? "Invited" : "Disabled"}</span>}
                  </td>
                  <td>{scopeText(o)}</td>
                  <td className="actions">
                    {o.user.status === "invited" && (
                      <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/resend-invite`), "Invitation sent again.")}>
                        Resend invite
                      </button>
                    )}
                    <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/sign-out`), "Signed out on every device.")}>
                      Sign out everywhere
                    </button>
                    {o.user.status === "disabled" ? (
                      <button className="ghost" onClick={() => void act(() => api("POST", `/platform/users/${o.user.id}/enable`), "Account enabled.")}>
                        Enable
                      </button>
                    ) : (
                      <button className="ghost danger" onClick={() => confirm(`Disable ${o.user.email}?`) && void act(() => api("POST", `/platform/users/${o.user.id}/disable`), "Account disabled.")}>
                        Disable
                      </button>
                    )}
                    <button className="ghost danger" onClick={() => confirm(`Remove Owner access from ${o.user.email}?`) && void act(() => api("DELETE", `/platform/organizations/${orgId}/owners/${o.user.id}`), "Owner access removed.")}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form className="stack" onSubmit={addOwner}>
          <h3>Add an Owner</h3>
          <div className="grid-2">
            <label>
              Email
              <input type="email" value={owner.email} onChange={(e) => setOwner({ ...owner, email: e.target.value })} required />
            </label>
            <label>
              Name
              <input value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} />
            </label>
          </div>
          <fieldset>
            <legend>Brands (none ticked = all brands)</legend>
            {data.brands.map((b) => (
              <label key={b.id} className="check">
                <input
                  type="checkbox"
                  checked={owner.brandIds.includes(b.id)}
                  onChange={(e) => setOwner({ ...owner, brandIds: e.target.checked ? [...owner.brandIds, b.id] : owner.brandIds.filter((x) => x !== b.id) })}
                />
                {b.nameEn}
              </label>
            ))}
          </fieldset>
          <button className="primary" disabled={action.busy}>
            Add Owner and send invitation
          </button>
        </form>
      </section>
      <section className="card">
        <h2>Brands</h2>
        <ul>
          {data.brands.map((b) => (
            <li key={b.id}>
              <strong>{b.nameEn}</strong> <span dir="rtl">{b.nameAr}</span> <span className="muted">· {b.branches.length} branches</span>
            </li>
          ))}
        </ul>
        <form className="stack" onSubmit={addBrand}>
          <h3>Add a brand</h3>
          <div className="grid-3">
            <label>
              Name (English)
              <input value={brand.nameEn} onChange={(e) => setBrand({ ...brand, nameEn: e.target.value })} required />
            </label>
            <label>
              الاسم (عربي)
              <input dir="rtl" value={brand.nameAr} onChange={(e) => setBrand({ ...brand, nameAr: e.target.value })} required />
            </label>
            <label>
              Short web name
              <input value={brand.slug} onChange={(e) => setBrand({ ...brand, slug: e.target.value })} required pattern="[a-z0-9-]+" placeholder="seekh-mashwy" />
            </label>
          </div>
          <button disabled={action.busy}>Create brand</button>
        </form>
      </section>
    </>
  );
}

export function Admins() {
  const { me } = useSession();
  const isSuper = me?.user.platformRole === "super_admin";
  const { data, error, reload } = useLoad(() => get<User[]>("/platform/admins"), []);
  const [form, setForm] = useState({ email: "", name: "", platformRole: "platform_admin" as "platform_admin" | "super_admin" });
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await action.run(() => api("POST", "/platform/admins", form))) {
      setMessage(`${form.email} added and invited.`);
      setForm({ email: "", name: "", platformRole: "platform_admin" });
      await reload();
    }
  };

  const remove = async (u: User) => {
    if (!confirm(`Remove ${u.email}? Their account is disabled.`)) return;
    if (await action.run(() => api("DELETE", `/platform/admins/${u.id}`))) {
      setMessage("Admin removed.");
      await reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Platform admins</h1>
          <p className="muted">Super admins create Owners and see analytics across all restaurants. They can't edit menus.</p>
        </div>
      </div>
      <Notice kind="success">{message}</Notice>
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
                <td>{u.platformRole === "super_admin" ? "Super admin" : "Platform admin"}</td>
                <td>{u.status === "active" ? "" : <span className="pill">{u.status}</span>}</td>
                <td className="actions">
                  {isSuper && u.id !== me?.user.id && u.status !== "disabled" && (
                    <button className="ghost danger" onClick={() => void remove(u)}>
                      Remove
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
          <h2>Add an admin</h2>
          <div className="grid-3">
            <label>
              Email
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
            </label>
            <label>
              Name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              Kind
              <select value={form.platformRole} onChange={(e) => setForm({ ...form, platformRole: e.target.value as typeof form.platformRole })}>
                <option value="platform_admin">Platform admin</option>
                <option value="super_admin">Super admin</option>
              </select>
            </label>
          </div>
          <button className="primary" disabled={action.busy}>
            Add and send invitation
          </button>
        </form>
      )}
    </>
  );
}
