import { Select } from "../Select";
import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, get, type ApprovalRule, type ChangeCategory, type Member, type Role, type SupportGrant } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, Loading, Notice, ShareLink, dateTime, linkOf, useAction, useLoad } from "../ui";

type Tab = "people" | "roles" | "rules" | "support";

/** Team: people and their access, roles, and approval rules (permissions plan, section 4a). */
export function Team() {
  const { can } = useSession();
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "people", label: "People", show: can("access.grant") },
    { key: "roles", label: "Roles", show: can("access.grant") || can("roles.manage") },
    { key: "rules", label: "Approval rules", show: can("roles.manage") },
    { key: "support", label: "Support access", show: can("roles.manage") },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<Tab>(visible[0]?.key ?? "people");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Team &amp; Roles</h1>
          <p className="muted">Who can do what. Nobody can give more access than they have themselves.</p>
          {can("data.export") && (
            <p className="muted">
              Export all data: one JSON file with every brand's catalog, menus, prices, promotions, design, branches, QR codes, publish history, approvals, team and activity log. Guest analytics and passwords are not included.
            </p>
          )}
        </div>
        {/* A plain link: the session cookie goes with it and the browser saves the attachment. Owners only (data.export). */}
        {can("data.export") && (
          <a className="button ghost" href="/api/organization/export" download>
            Export all data
          </a>
        )}
      </div>
      <div className="tabs" role="tablist">
        {visible.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "people" && <People />}
      {tab === "roles" && <Roles />}
      {tab === "rules" && <Rules />}
      {tab === "support" && <Support />}
    </>
  );
}

/* ----- support access (permissions plan, section 7) ----- */

/** Owners let a platform admin read (never change) the organization for a few days, and can end it any time. */
function Support() {
  const list = useLoad(() => get<SupportGrant[]>("/team/support"), []);
  const [email, setEmail] = useState("");
  const [days, setDays] = useState(3);
  const [note, setNote] = useState("");
  const [scopeType, setScopeType] = useState<ScopeType>("organization");
  const [scopeId, setScopeId] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();

  const open = async (e: FormEvent) => {
    e.preventDefault();
    const body = { email, days, note, scopeType, ...(scopeType === "organization" ? {} : { scopeId }) };
    const g = await action.run(() => api<SupportGrant>("POST", "/team/support", body));
    if (g) {
      setMessage(`${g.adminEmail} can read your menus until ${dateTime(g.expiresAt)}.`);
      setEmail("");
      setNote("");
      await list.reload();
    }
  };

  const revoke = async (g: SupportGrant) => {
    if (!confirm(`End support access for ${g.adminEmail} now?`)) return;
    if (await action.run(() => api("POST", `/team/support/${g.id}/revoke`))) {
      setMessage("Support access ended.");
      await list.reload();
    }
  };

  if (list.error) return <Notice kind="error">{list.error}</Notice>;
  if (!list.data) return <Loading />;

  return (
    <>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      <p className="muted">
        Platform support can look at your menus, prices and activity to help you, but can never change, approve or publish anything. Nobody can sign in as you or your team. Everything support
        opens is recorded in the activity log.
      </p>
      <table className="table card">
        <thead>
          <tr>
            <th>Platform admin</th>
            <th>Covers</th>
            <th>Until</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                Nobody from the platform has support access.
              </td>
            </tr>
          )}
          {list.data.map((g) => (
            <tr key={g.id}>
              <td>
                <strong>{g.adminName || g.adminEmail}</strong>
                <small className="muted block">{g.adminEmail}</small>
                {g.note && <small className="muted block">{g.note}</small>}
              </td>
              <td>{g.scopeName}</td>
              <td>
                {g.status === "active" ? <span className="pill warn">Until {dateTime(g.expiresAt)}</span> : <span className="pill">{g.status === "revoked" ? `Ended ${dateTime(g.revokedAt)}` : `Expired ${dateTime(g.expiresAt)}`}</span>}
              </td>
              <td className="actions">
                {g.status === "active" && (
                  <button className="link danger" disabled={action.busy} onClick={() => void revoke(g)}>
                    End now
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="card stack" onSubmit={open}>
        <h2>Give support access</h2>
        <label>
          Platform admin's email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="support@…" />
        </label>
        <ScopePicker
          scopeType={scopeType}
          scopeId={scopeId}
          onChange={(t, id) => {
            setScopeType(t);
            setScopeId(id);
          }}
        />
        <label>
          For how long
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 2, 3, 5, 7, 10, 14].map((d) => (
              <option key={d} value={d}>
                {d === 1 ? "1 day" : `${d} days`}
                {d === 3 ? " (usual)" : d === 14 ? " (longest allowed)" : ""}
              </option>
            ))}
          </Select>
        </label>
        <label>
          What do you need help with? (optional)
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </label>
        <button className="primary" disabled={action.busy}>
          Give read-only access
        </button>
      </form>
    </>
  );
}

/* ----- scope picker shared by people and rules ----- */

type ScopeType = "organization" | "brand" | "branch";

function ScopePicker({ scopeType, scopeId, onChange, allowOrg = true }: { scopeType: ScopeType; scopeId: string; onChange: (t: ScopeType, id: string) => void; allowOrg?: boolean }) {
  const { brands, branches } = useOrg();
  return (
    <div className="grid-2">
      <label>
        Where
        <Select
          value={scopeType}
          onChange={(e) => {
            const t = e.target.value as ScopeType;
            onChange(t, t === "brand" ? brands[0]?.id ?? "" : t === "branch" ? branches[0]?.id ?? "" : "");
          }}
        >
          {allowOrg && <option value="organization">All brands and branches</option>}
          <option value="brand">One brand (all its branches)</option>
          <option value="branch">One branch</option>
        </Select>
      </label>
      {scopeType !== "organization" && (
        <label>
          {scopeType === "brand" ? "Brand" : "Branch"}
          <Select value={scopeId} onChange={(e) => onChange(scopeType, e.target.value)}>
            {scopeType === "brand"
              ? brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameEn}
                  </option>
                ))
              : branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {brands.find((x) => x.id === b.brandId)?.nameEn} · {b.nameEn}
                  </option>
                ))}
          </Select>
        </label>
      )}
    </div>
  );
}

/* ----- people ----- */

function People() {
  const { me } = useSession();
  const members = useLoad(() => get<Member[]>("/team/members"), []);
  const roles = useLoad(() => get<Role[]>("/team/roles"), []);
  const [adding, setAdding] = useState<Member | "new" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const action = useAction();
  const ask = useConfirm();

  const removeGrant = async (m: Member, grantId: string, roleName: string) => {
    if (!confirm(`Remove ${roleName} from ${m.user.name || m.user.email}? It takes effect on their next click.`)) return;
    setLink(null);
    if (await action.run(() => api("DELETE", `/team/grants/${grantId}`))) {
      setMessage("Access removed.");
      await members.reload();
    }
  };

  /** Lost phone: they sign in with their password alone and set two-step up again. */
  const resetTwoStep = async (m: Member) => {
    if (!(await ask({ title: `Turn off two-step sign-in for ${m.user.name || m.user.email}?`, body: "For a lost phone. They're signed out everywhere, then sign in with their password alone and can set it up again from Your account.", confirmLabel: "Turn off", danger: true }))) return;
    if (await action.run(() => api("POST", `/team/members/${m.user.id}/two-step/reset`))) {
      setMessage(`Two-step sign-in is off for ${m.user.email}.`);
      await members.reload();
    }
  };

  const resend = async (m: Member) => {
    setLink(null);
    const r = await action.run(() => api("POST", `/team/members/${m.user.id}/resend-invite`));
    if (!r) return;
    setLink(linkOf(r));
    setMessage(linkOf(r) ? null : `Invitation sent again to ${m.user.email}.`);
  };

  if (members.error) return <Notice kind="error">{members.error}</Notice>;
  if (!members.data || !roles.data) return <Loading />;

  return (
    <>
      {me && !me.user.twoStep && me.grants.some((g) => g.scopeType === "organization") && (
        <Notice kind="warning">
          As an Owner you can change everything. Protect your account with <Link to="/account">two-step sign-in</Link>.
        </Notice>
      )}
      <Notice kind="success">{message}</Notice>
      <ShareLink link={link} />
      <Notice kind="error">{action.error}</Notice>
      <div className="row-end">
        <button className="primary" onClick={() => setAdding("new")}>
          Add a person
        </button>
      </div>
      <table className="table card">
        <thead>
          <tr>
            <th>Person</th>
            <th>Access</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {members.data.map((m) => (
            <tr key={m.user.id}>
              <td>
                <strong>{m.user.name || m.user.email}</strong>
                <small className="muted block">{m.user.email}</small>
                {m.user.status === "invited" && <span className="pill warn">Invited</span>}
                {m.user.twoStep && <span className="pill ok" title="Signs in with a code from an authenticator app">Two-step</span>}
                {m.user.status === "disabled" && <span className="pill">Disabled</span>}
              </td>
              <td>
                <ul className="grants">
                  {m.grants.map((g) => (
                    <li key={g.id}>
                      <strong>{g.roleName}</strong> · {g.scopeName ?? g.scopeType}
                      {g.expiresAt && <span className={`pill${g.expired ? "" : " warn"}`}>{g.expired ? "Expired" : `Until ${dateTime(g.expiresAt)}`}</span>}
                      {m.user.id !== me?.user.id && g.roleName !== "Owner" && (
                        <button className="link danger" onClick={() => void removeGrant(m, g.id, g.roleName)}>
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </td>
              <td className="actions">
                {m.user.id !== me?.user.id && (
                  <button className="ghost" onClick={() => setAdding(m)}>
                    Give access
                  </button>
                )}
                {m.user.twoStep && m.user.id !== me?.user.id && me?.grants.some((g) => g.scopeType === "organization") && (
                  <button className="ghost" onClick={() => void resetTwoStep(m)}>
                    Turn off two-step…
                  </button>
                )}
                {m.user.status === "invited" && (
                  <button className="ghost" onClick={() => void resend(m)}>
                    Resend invite
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && (
        <AddAccess
          member={adding === "new" ? null : adding}
          roles={roles.data.filter((r) => !r.locked && !r.archivedAt)}
          onClose={() => setAdding(null)}
          onDone={async (msg, shared) => {
            setAdding(null);
            setMessage(msg);
            setLink(shared ?? null);
            await members.reload();
          }}
        />
      )}
    </>
  );
}

function AddAccess({ member, roles, onClose, onDone }: { member: Member | null; roles: Role[]; onClose: () => void; onDone: (msg: string, link?: string | null) => void }) {
  const { brands } = useOrg();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [roleId, setRoleId] = useState(roles[0]?.id ?? "");
  const [scopeType, setScopeType] = useState<ScopeType>("brand");
  const [scopeId, setScopeId] = useState(brands[0]?.id ?? "");
  const [until, setUntil] = useState("");
  const { me } = useSession();
  const { busy, error, run } = useAction();
  const role = roles.find((r) => r.id === roleId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const grant = { roleId, scopeType, scopeId: scopeType === "organization" ? me!.user.organizationId! : scopeId, expiresAt: until ? new Date(`${until}T23:59:59`).toISOString() : null };
    const r = member
      ? await run(() => api("POST", `/team/members/${member.user.id}/grants`, { grants: [grant] }))
      : await run(() => api<{ invited: boolean; link?: string }>("POST", "/team/members", { email, name, grants: [grant] }));
    if (!r) return;
    if (member) return onDone(`Access given to ${member.user.name || member.user.email}.`);
    const added = r as { invited: boolean; link?: string };
    onDone(!added.invited ? `Access given to ${email}.` : added.link ? `Added ${email}.` : `Added ${email}. They've been emailed an invitation to set their password.`, added.link);
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{member ? `Give ${member.user.name || member.user.email} access` : "Add a person"}</h2>
        {!member && (
          <div className="grid-2">
            <label>
              Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            </label>
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          </div>
        )}
        <label>
          Role
          <Select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
          {role && <small className="muted">{role.description}</small>}
        </label>
        <ScopePicker
          scopeType={scopeType}
          scopeId={scopeId}
          onChange={(t, id) => {
            setScopeType(t);
            setScopeId(id);
          }}
        />
        <label className="narrow">
          Until (optional)
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !roleId}>
            {member ? "Give access" : "Add and send invitation"}
          </button>
        </div>
      </form>
    </div>
  );
}

/* ----- roles ----- */

const CAPABILITY_GROUPS: { title: string; prefixes: string[] }[] = [
  { title: "Organization", prefixes: ["org.", "brand.manage", "branch.manage", "access.", "roles.", "notifications.", "data.", "domains."] },
  { title: "Catalog", prefixes: ["catalog.", "price.", "media.", "import."] },
  { title: "Branch menus", prefixes: ["branch.assign", "branch.price", "menu.edit", "menu.arrange", "menu.schedule"] },
  { title: "Sold out", prefixes: ["availability."] },
  { title: "Promotions and branding", prefixes: ["promotion.", "branding.", "banner."] },
  { title: "Approve and publish", prefixes: ["approve.", "publish", "menu.rollback", "qr."] },
  { title: "Insights", prefixes: ["analytics.", "audit."] },
];

function Roles() {
  const { can } = useSession();
  const roles = useLoad(() => get<Role[]>("/team/roles"), []);
  const caps = useLoad(() => get<{ key: string; label: string }[]>("/team/capabilities"), []);
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();

  if (roles.error) return <Notice kind="error">{roles.error}</Notice>;
  if (!roles.data || !caps.data) return <Loading />;

  const archive = async (r: Role) => {
    if (!confirm(`Archive the ${r.name} role?`)) return;
    if (await action.run(() => api("POST", `/team/roles/${r.id}/archive`))) {
      setMessage(`${r.name} archived.`);
      await roles.reload();
    }
  };

  return (
    <>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      {can("roles.manage") && (
        <div className="row-end">
          <button className="primary" onClick={() => setEditing("new")}>
            New role
          </button>
        </div>
      )}
      <table className="table card">
        <thead>
          <tr>
            <th>Role</th>
            <th className="num">Permissions</th>
            <th className="num">People</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {roles.data
            .filter((r) => !r.archivedAt)
            .map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{r.name}</strong>
                  {r.locked && <span className="pill">Set by the platform</span>}
                  <small className="muted block">{r.description}</small>
                </td>
                <td className="num">{r.capabilities.length}</td>
                <td className="num">{r.assigned}</td>
                <td className="actions">
                  <button className="ghost" onClick={() => setEditing(r)}>
                    {can("roles.manage") && !r.locked ? "Edit" : "View"}
                  </button>
                  {can("roles.manage") && !r.locked && r.assigned === 0 && (
                    <button className="ghost danger" onClick={() => void archive(r)}>
                      Archive
                    </button>
                  )}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      {editing && (
        <RoleEditor
          role={editing === "new" ? null : editing}
          capabilities={caps.data}
          readOnly={!can("roles.manage") || (editing !== "new" && editing.locked)}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            setMessage(msg);
            await roles.reload();
          }}
        />
      )}
    </>
  );
}

function RoleEditor({ role, capabilities, readOnly, onClose, onSaved }: { role: Role | null; capabilities: { key: string; label: string }[]; readOnly: boolean; onClose: () => void; onSaved: (m: string) => void }) {
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [selected, setSelected] = useState(new Set(role?.capabilities ?? []));
  const { busy, error, run } = useAction();

  const groups = useMemo(() => {
    const used = new Set<string>();
    const out = CAPABILITY_GROUPS.map((g) => {
      const items = capabilities.filter((c) => !used.has(c.key) && g.prefixes.some((p) => c.key === p || c.key.startsWith(p)));
      items.forEach((c) => used.add(c.key));
      return { title: g.title, items };
    });
    const rest = capabilities.filter((c) => !used.has(c.key));
    if (rest.length) out.push({ title: "Other", items: rest });
    return out.filter((g) => g.items.length);
  }, [capabilities]);

  const toggle = (key: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { name, description, capabilities: [...selected] };
    const r = role ? await run(() => api("PATCH", `/team/roles/${role.id}`, body)) : await run(() => api("POST", "/team/roles", body));
    if (r) onSaved(role ? `${name} updated. Everyone with this role gets the change on their next click.` : `${name} created.`);
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog wide" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{role ? role.name : "New role"}</h2>
        <div className="grid-2">
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} required />
          </label>
          <label>
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} disabled={readOnly} />
          </label>
        </div>
        <div className="cap-groups">
          {groups.map((g) => (
            <fieldset key={g.title}>
              <legend>{g.title}</legend>
              {g.items.map((c) => (
                <label key={c.key} className="check">
                  <input type="checkbox" checked={selected.has(c.key)} onChange={() => toggle(c.key)} disabled={readOnly} />
                  {c.label}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {readOnly ? "Close" : "Cancel"}
          </button>
          {!readOnly && (
            <button className="primary" disabled={busy}>
              Save role
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/* ----- approval rules ----- */

interface RulesData {
  categories: ChangeCategory[];
  defaults: Record<ChangeCategory, { required: boolean; allowSelfApproval: boolean }>;
  rules: ApprovalRule[];
}

function Rules() {
  const { brands, branches } = useOrg();
  const { data, error, reload } = useLoad(() => get<RulesData>("/team/approval-rules"), []);
  const [message, setMessage] = useState<string | null>(null);
  const [scopeType, setScopeType] = useState<ScopeType>("branch");
  const [scopeId, setScopeId] = useState(branches[0]?.id ?? "");
  const [category, setCategory] = useState<ChangeCategory>("price.branch");
  const action = useAction();

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const scopeName = (r: { scopeType: ScopeType; scopeId: string }) =>
    r.scopeType === "organization"
      ? "Everywhere"
      : r.scopeType === "brand"
        ? brands.find((b) => b.id === r.scopeId)?.nameEn ?? "A brand"
        : (() => {
            const b = branches.find((x) => x.id === r.scopeId);
            return b ? `${brands.find((x) => x.id === b.brandId)?.nameEn} · ${b.nameEn}` : "A branch";
          })();

  const orgRule = (c: ChangeCategory) => data.rules.find((r) => r.category === c && r.scopeType === "organization");

  const save = async (body: Record<string, unknown>, msg: string) => {
    if (await action.run(() => api("PUT", "/team/approval-rules", body))) {
      setMessage(msg);
      await reload();
    }
  };

  const remove = async (r: ApprovalRule) => {
    if (await action.run(() => api("DELETE", `/team/approval-rules/${r.id}`))) {
      setMessage("Exception removed. The broader rule applies again.");
      await reload();
    }
  };

  return (
    <>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      <section className="card">
        <h2>Everywhere</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Kind of change</th>
              <th>Needs a second person</th>
              <th>Author may approve their own</th>
            </tr>
          </thead>
          <tbody>
            {data.categories.map((c) => {
              const rule = orgRule(c) ?? { ...data.defaults[c] };
              return (
                <tr key={c}>
                  <td>{CATEGORY_LABELS[c] ?? c}</td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${CATEGORY_LABELS[c]} needs approval`}
                      checked={rule.required}
                      onChange={(e) => void save({ category: c, scopeType: "organization", required: e.target.checked, allowSelfApproval: rule.allowSelfApproval }, "Rule saved.")}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${CATEGORY_LABELS[c]} self-approval`}
                      checked={rule.allowSelfApproval}
                      disabled={!rule.required}
                      onChange={(e) => void save({ category: c, scopeType: "organization", required: rule.required, allowSelfApproval: e.target.checked }, "Rule saved.")}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <small className="muted">Owners can always approve their own changes; it's recorded in the activity log.</small>
      </section>

      <section className="card">
        <h2>Exceptions for a brand or branch</h2>
        {data.rules.filter((r) => r.scopeType !== "organization").length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <table className="table">
            <tbody>
              {data.rules
                .filter((r) => r.scopeType !== "organization")
                .map((r) => (
                  <tr key={r.id}>
                    <td>{scopeName(r)}</td>
                    <td>{CATEGORY_LABELS[r.category] ?? r.category}</td>
                    <td>{r.required ? (r.allowSelfApproval ? "Approval, author may self-approve" : "Needs approval") : "No approval"}</td>
                    <td className="actions">
                      <button className="link danger" onClick={() => void remove(r)}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        <div className="stack">
          <h3>Add an exception</h3>
          <ScopePicker
            allowOrg={false}
            scopeType={scopeType}
            scopeId={scopeId}
            onChange={(t, id) => {
              setScopeType(t);
              setScopeId(id);
            }}
          />
          <label>
            Kind of change
            <Select value={category} onChange={(e) => setCategory(e.target.value as ChangeCategory)}>
              {data.categories.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c] ?? c}
                </option>
              ))}
            </Select>
          </label>
          <div className="row-end">
            <button onClick={() => void save({ category, scopeType, scopeId, required: false }, "Exception saved: no approval needed there.")}>No approval needed here</button>
            <button onClick={() => void save({ category, scopeType, scopeId, required: true }, "Exception saved: approval needed there.")}>Approval needed here</button>
          </div>
        </div>
      </section>
    </>
  );
}
