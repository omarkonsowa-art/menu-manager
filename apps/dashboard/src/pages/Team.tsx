import { Select } from "../Select";
import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, get, type ApprovalRule, type ChangeCategory, type Member, type Role, type SupportGrant } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { nm, t, tn, tr, tx } from "../i18n";
import { CATEGORY_LABELS, Loading, Notice, ShareLink, dateTime, linkOf, useAction, useLoad } from "../ui";

type Tab = "people" | "roles" | "rules" | "support";

/** Team: people and their access, roles, and approval rules (permissions plan, section 4a). */
export function Team() {
  const { can } = useSession();
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "people", label: t("People"), show: can("access.grant") },
    { key: "roles", label: t("Roles"), show: can("access.grant") || can("roles.manage") },
    { key: "rules", label: t("Approval rules"), show: can("roles.manage") },
    { key: "support", label: t("Support access"), show: can("roles.manage") },
  ];
  const visible = tabs.filter((x) => x.show);
  const [tab, setTab] = useState<Tab>(visible[0]?.key ?? "people");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Team & Roles")}</h1>
          <p className="muted">{t("Who can do what. Nobody can give more access than they have themselves.")}</p>
          {can("data.export") && (
            <p className="muted">
              {t("Export all data: one JSON file with every brand's catalog, menus, prices, promotions, design, branches, QR codes, publish history, approvals, team and activity log. Guest analytics and passwords are not included.")}
            </p>
          )}
        </div>
        {/* A plain link: the session cookie goes with it and the browser saves the attachment. Owners only (data.export). */}
        {can("data.export") && (
          <a className="button ghost" href="/api/organization/export" download>
            {t("Export all data")}
          </a>
        )}
      </div>
      <div className="tabs" role="tablist">
        {visible.map((x) => (
          <button key={x.key} role="tab" aria-selected={tab === x.key} className={tab === x.key ? "on" : ""} onClick={() => setTab(x.key)}>
            {x.label}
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
      setMessage(t("{email} can read your menus until {date}.", { email: g.adminEmail, date: dateTime(g.expiresAt) }));
      setEmail("");
      setNote("");
      await list.reload();
    }
  };

  const revoke = async (g: SupportGrant) => {
    if (!confirm(t("End support access for {email} now?", { email: g.adminEmail }))) return;
    if (await action.run(() => api("POST", `/team/support/${g.id}/revoke`))) {
      setMessage(t("Support access ended."));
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
        {t(
          "Platform support can look at your menus, prices and activity to help you, but can never change, approve or publish anything. Nobody can sign in as you or your team. Everything support opens is recorded in the activity log.",
        )}
      </p>
      <table className="table card">
        <thead>
          <tr>
            <th>{t("Platform admin")}</th>
            <th>{t("Covers")}</th>
            <th>{t("Until")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                {t("Nobody from the platform has support access.")}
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
              <td>{tr(g.scopeName ?? "")}</td>
              <td>
                {g.status === "active" ? (
                  <span className="pill warn">{t("Until {date}", { date: dateTime(g.expiresAt) })}</span>
                ) : (
                  <span className="pill">{g.status === "revoked" ? t("Ended {date}", { date: dateTime(g.revokedAt) }) : t("Expired {date}", { date: dateTime(g.expiresAt) })}</span>
                )}
              </td>
              <td className="actions">
                {g.status === "active" && (
                  <button className="link danger" disabled={action.busy} onClick={() => void revoke(g)}>
                    {t("End now")}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="card stack" onSubmit={open}>
        <h2>{t("Give support access")}</h2>
        <label>
          {t("Platform admin's email")}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="support@…" />
        </label>
        <ScopePicker
          scopeType={scopeType}
          scopeId={scopeId}
          onChange={(type, id) => {
            setScopeType(type);
            setScopeId(id);
          }}
        />
        <label>
          {t("For how long")}
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 2, 3, 5, 7, 10, 14].map((d) => (
              <option key={d} value={d}>
                {d === 3 ? t("{n} days (usual)", { n: d }) : d === 14 ? t("{n} days (longest allowed)", { n: d }) : tn(d, "{n} day", "{n} days")}
              </option>
            ))}
          </Select>
        </label>
        <label>
          {t("What do you need help with? (optional)")}
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </label>
        <button className="primary" disabled={action.busy}>
          {t("Give read-only access")}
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
        {t("Where")}
        <Select
          value={scopeType}
          onChange={(e) => {
            const type = e.target.value as ScopeType;
            onChange(type, type === "brand" ? brands[0]?.id ?? "" : type === "branch" ? branches[0]?.id ?? "" : "");
          }}
        >
          {allowOrg && <option value="organization">{t("All brands and branches")}</option>}
          <option value="brand">{t("One brand (all its branches)")}</option>
          <option value="branch">{t("One branch")}</option>
        </Select>
      </label>
      {scopeType !== "organization" && (
        <label>
          {scopeType === "brand" ? t("Brand") : t("Branch")}
          <Select value={scopeId} onChange={(e) => onChange(scopeType, e.target.value)}>
            {scopeType === "brand"
              ? brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {nm(b)}
                  </option>
                ))
              : branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {nm(brands.find((x) => x.id === b.brandId))} · {nm(b)}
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
    if (!confirm(t("Remove {role} from {name}? It takes effect on their next click.", { role: tr(roleName), name: m.user.name || m.user.email }))) return;
    setLink(null);
    if (await action.run(() => api("DELETE", `/team/grants/${grantId}`))) {
      setMessage(t("Access removed."));
      await members.reload();
    }
  };

  /** Lost phone: they sign in with their password alone and set two-step up again. */
  const resetTwoStep = async (m: Member) => {
    if (!(await ask({
          title: t("Turn off two-step sign-in for {name}?", { name: m.user.name || m.user.email }),
          body: t("For a lost phone. They're signed out everywhere, then sign in with their password alone and can set it up again from Your account."),
          confirmLabel: t("Turn off"),
          danger: true,
        }))) return;
    if (await action.run(() => api("POST", `/team/members/${m.user.id}/two-step/reset`))) {
      setMessage(t("Two-step sign-in is off for {email}.", { email: m.user.email }));
      await members.reload();
    }
  };

  const resend = async (m: Member) => {
    setLink(null);
    const r = await action.run(() => api("POST", `/team/members/${m.user.id}/resend-invite`));
    if (!r) return;
    setLink(linkOf(r));
    setMessage(linkOf(r) ? null : t("Invitation sent again to {email}.", { email: m.user.email }));
  };

  if (members.error) return <Notice kind="error">{members.error}</Notice>;
  if (!members.data || !roles.data) return <Loading />;

  return (
    <>
      {me && !me.user.twoStep && me.grants.some((g) => g.scopeType === "organization") && (
        <Notice kind="warning">
          {tx("As an Owner you can change everything. Protect your account with {link}.", { link: <Link to="/account">{t("two-step sign-in")}</Link> })}
        </Notice>
      )}
      <Notice kind="success">{message}</Notice>
      <ShareLink link={link} />
      <Notice kind="error">{action.error}</Notice>
      <div className="row-end">
        <button className="primary" onClick={() => setAdding("new")}>
          {t("Add a person")}
        </button>
      </div>
      <table className="table card">
        <thead>
          <tr>
            <th>{t("Person")}</th>
            <th>{t("Access")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {members.data.map((m) => (
            <tr key={m.user.id}>
              <td>
                <strong>{m.user.name || m.user.email}</strong>
                <small className="muted block">{m.user.email}</small>
                {m.user.status === "invited" && <span className="pill warn">{t("Invited")}</span>}
                {m.user.twoStep && <span className="pill ok" title={t("Signs in with a code from an authenticator app")}>
                    {t("Two-step")}
                  </span>}
                {m.user.status === "disabled" && <span className="pill">{t("Disabled")}</span>}
              </td>
              <td>
                <ul className="grants">
                  {m.grants.map((g) => (
                    <li key={g.id}>
                      <strong>{tr(g.roleName)}</strong> · {tr(g.scopeName ?? g.scopeType)}
                      {g.expiresAt && <span className={`pill${g.expired ? "" : " warn"}`}>{g.expired ? t("Expired") : t("Until {date}", { date: dateTime(g.expiresAt) })}</span>}
                      {m.user.id !== me?.user.id && g.roleName !== "Owner" && (
                        <button className="link danger" onClick={() => void removeGrant(m, g.id, g.roleName)}>
                          {t("Remove")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </td>
              <td className="actions">
                {m.user.id !== me?.user.id && (
                  <button className="ghost" onClick={() => setAdding(m)}>
                    {t("Give access")}
                  </button>
                )}
                {m.user.twoStep && m.user.id !== me?.user.id && me?.grants.some((g) => g.scopeType === "organization") && (
                  <button className="ghost" onClick={() => void resetTwoStep(m)}>
                    {t("Turn off two-step…")}
                  </button>
                )}
                {m.user.status === "invited" && (
                  <button className="ghost" onClick={() => void resend(m)}>
                    {t("Resend invite")}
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
    if (member) return onDone(t("Access given to {name}.", { name: member.user.name || member.user.email }));
    const added = r as { invited: boolean; link?: string };
    onDone(
      !added.invited
        ? t("Access given to {name}.", { name: email })
        : added.link
          ? t("Added {email}.", { email })
          : t("Added {email}. They've been emailed an invitation to set their password.", { email }),
      added.link,
    );
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{member ? t("Give {name} access", { name: member.user.name || member.user.email }) : t("Add a person")}</h2>
        {!member && (
          <div className="grid-2">
            <label>
              {t("Email")}
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            </label>
            <label>
              {t("Name")}
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          </div>
        )}
        <label>
          {t("Role")}
          <Select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {tr(r.name)}
              </option>
            ))}
          </Select>
          {role && <small className="muted">{tr(role.description)}</small>}
        </label>
        <ScopePicker
          scopeType={scopeType}
          scopeId={scopeId}
          onChange={(type, id) => {
            setScopeType(type);
            setScopeId(id);
          }}
        />
        <label className="narrow">
          {t("Until (optional)")}
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy || !roleId}>
            {member ? t("Give access") : t("Add and send invitation")}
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
  { title: "Insights|group", prefixes: ["analytics.", "audit."] },
  { title: "Delivery dispatch", prefixes: ["dispatch."] },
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
    if (!confirm(t("Archive the {name} role?", { name: r.name }))) return;
    if (await action.run(() => api("POST", `/team/roles/${r.id}/archive`))) {
      setMessage(t("{name} archived.", { name: r.name }));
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
            {t("New role")}
          </button>
        </div>
      )}
      <table className="table card">
        <thead>
          <tr>
            <th>{t("Role")}</th>
            <th className="num">{t("Permissions")}</th>
            <th className="num">{t("People")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {roles.data
            .filter((r) => !r.archivedAt)
            .map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{tr(r.name)}</strong>
                  {r.locked && <span className="pill">{t("Set by the platform")}</span>}
                  <small className="muted block">{tr(r.description)}</small>
                </td>
                <td className="num">{r.capabilities.length}</td>
                <td className="num">{r.assigned}</td>
                <td className="actions">
                  <button className="ghost" onClick={() => setEditing(r)}>
                    {can("roles.manage") && !r.locked ? t("Edit") : t("View")}
                  </button>
                  {can("roles.manage") && !r.locked && r.assigned === 0 && (
                    <button className="ghost danger" onClick={() => void archive(r)}>
                      {t("Archive")}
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
    if (r) onSaved(role ? t("{name} updated. Everyone with this role gets the change on their next click.", { name }) : t("{name} created.", { name }));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog wide" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{role ? tr(role.name) : t("New role")}</h2>
        <div className="grid-2">
          <label>
            {t("Name")}
            <input value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} required />
          </label>
          <label>
            {t("Description")}
            <input value={description} onChange={(e) => setDescription(e.target.value)} disabled={readOnly} />
          </label>
        </div>
        <div className="cap-groups">
          {groups.map((g) => (
            <fieldset key={g.title}>
              <legend>{t(g.title)}</legend>
              {g.items.map((c) => (
                <label key={c.key} className="check">
                  <input type="checkbox" checked={selected.has(c.key)} onChange={() => toggle(c.key)} disabled={readOnly} />
                  {tr(c.label)}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {readOnly ? t("Close") : t("Cancel")}
          </button>
          {!readOnly && (
            <button className="primary" disabled={busy}>
              {t("Save role")}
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
      ? t("Everywhere")
      : r.scopeType === "brand"
        ? nm(brands.find((b) => b.id === r.scopeId)) || t("A brand")
        : (() => {
            const b = branches.find((x) => x.id === r.scopeId);
            return b ? `${nm(brands.find((x) => x.id === b.brandId))} · ${nm(b)}` : t("A branch");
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
      setMessage(t("Exception removed. The broader rule applies again."));
      await reload();
    }
  };

  return (
    <>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{action.error}</Notice>
      <section className="card">
        <h2>{t("Everywhere")}</h2>
        <table className="table">
          <thead>
            <tr>
              <th>{t("Kind of change")}</th>
              <th>{t("Needs a second person")}</th>
              <th>{t("Author may approve their own")}</th>
            </tr>
          </thead>
          <tbody>
            {data.categories.map((c) => {
              const rule = orgRule(c) ?? { ...data.defaults[c] };
              return (
                <tr key={c}>
                  <td>{t(CATEGORY_LABELS[c] ?? c)}</td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={t("{category} needs approval", { category: t(CATEGORY_LABELS[c] ?? c) })}
                      checked={rule.required}
                      onChange={(e) => void save({ category: c, scopeType: "organization", required: e.target.checked, allowSelfApproval: rule.allowSelfApproval }, t("Rule saved."))}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={t("{category} self-approval", { category: t(CATEGORY_LABELS[c] ?? c) })}
                      checked={rule.allowSelfApproval}
                      disabled={!rule.required}
                      onChange={(e) => void save({ category: c, scopeType: "organization", required: rule.required, allowSelfApproval: e.target.checked }, t("Rule saved."))}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <small className="muted">{t("Owners can always approve their own changes; it's recorded in the activity log.")}</small>
      </section>

      <section className="card">
        <h2>{t("Exceptions for a brand or branch")}</h2>
        {data.rules.filter((r) => r.scopeType !== "organization").length === 0 ? (
          <p className="muted">{t("None yet.")}</p>
        ) : (
          <table className="table">
            <tbody>
              {data.rules
                .filter((r) => r.scopeType !== "organization")
                .map((r) => (
                  <tr key={r.id}>
                    <td>{scopeName(r)}</td>
                    <td>{t(CATEGORY_LABELS[r.category] ?? r.category)}</td>
                    <td>{r.required ? (r.allowSelfApproval ? t("Approval, author may self-approve") : t("Needs approval")) : t("No approval")}</td>
                    <td className="actions">
                      <button className="link danger" onClick={() => void remove(r)}>
                        {t("Remove")}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        <div className="stack">
          <h3>{t("Add an exception")}</h3>
          <ScopePicker
            allowOrg={false}
            scopeType={scopeType}
            scopeId={scopeId}
            onChange={(type, id) => {
              setScopeType(type);
              setScopeId(id);
            }}
          />
          <label>
            {t("Kind of change")}
            <Select value={category} onChange={(e) => setCategory(e.target.value as ChangeCategory)}>
              {data.categories.map((c) => (
                <option key={c} value={c}>
                  {t(CATEGORY_LABELS[c] ?? c)}
                </option>
              ))}
            </Select>
          </label>
          <div className="row-end">
            <button onClick={() => void save({ category, scopeType, scopeId, required: false }, t("Exception saved: no approval needed there."))}>{t("No approval needed here")}</button>
            <button onClick={() => void save({ category, scopeType, scopeId, required: true }, t("Exception saved: approval needed there."))}>{t("Approval needed here")}</button>
          </div>
        </div>
      </section>
    </>
  );
}
