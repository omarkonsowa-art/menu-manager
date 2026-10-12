import { Select } from "../Select";
import { useState } from "react";
import { get, type AuditEntry } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { nm, t } from "../i18n";
import { Loading, Notice, dateTime, useLoad } from "../ui";

interface Row extends AuditEntry {
  brandId?: string | null;
  branchId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
}

const ACTIONS: { value: string; label: string }[] = [
  { value: "", label: "Everything" },
  { value: "publish", label: "Publishing" },
  { value: "approval", label: "Approvals" },
  { value: "update", label: "Edits" },
  { value: "import", label: "Imports" },
  { value: "grant", label: "Access changes" },
  { value: "auth", label: "Sign-ins and passwords" },
];

const PAGE = 100;

/** Audit Log: who changed what and when, filtered to what the person may see. */
export function Audit() {
  const { brands, branches } = useOrg();
  const { me } = useSession();
  const [action, setAction] = useState("");
  const [place, setPlace] = useState("");
  const [rows, setRows] = useState<Row[]>([]);

  const query = (before?: string) => {
    const q = new URLSearchParams({ limit: String(PAGE) });
    if (action) q.set("action", action);
    if (place.startsWith("brand:")) q.set("brandId", place.slice(6));
    if (place.startsWith("branch:")) q.set("branchId", place.slice(7));
    if (before) q.set("before", before);
    return q;
  };

  const { error, loading, data } = useLoad(async () => {
    const r = await get<Row[]>(`/audit?${query()}`);
    setRows(r);
    return r;
  }, [action, place]);

  const more = async () => {
    const last = rows.at(-1);
    if (last) setRows([...rows, ...(await get<Row[]>(`/audit?${query(last.createdAt)}`))]);
  };

  const placeName = (r: Row) => {
    if (r.branchId) return nm(branches.find((b) => b.id === r.branchId));
    if (r.brandId) return nm(brands.find((b) => b.id === r.brandId));
    return "";
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Audit Log")}</h1>
          <p className="muted">{t("Every change, approval, publication and access change. Entries can't be edited or deleted.")}</p>
        </div>
        {/* Support may read the log but not export it. */}
        {!me?.support && (
          <a className="button ghost" href={`/api/audit?${query()}&format=csv`}>
            {t("Download CSV")}
          </a>
        )}
      </div>
      <div className="toolbar">
        <Select value={action} onChange={(e) => setAction(e.target.value)} aria-label={t("Kind of activity")}>
          {ACTIONS.map((a) => (
            <option key={a.value} value={a.value}>
              {t(a.label)}
            </option>
          ))}
        </Select>
        <Select value={place} onChange={(e) => setPlace(e.target.value)} aria-label={t("Brand or branch")}>
          <option value="">{t("All brands and branches")}</option>
          {brands.map((b) => (
            <optgroup key={b.id} label={nm(b)}>
              <option value={`brand:${b.id}`}>{t("{name} (whole brand)", { name: nm(b) })}</option>
              {branches
                .filter((x) => x.brandId === b.id)
                .map((x) => (
                  <option key={x.id} value={`branch:${x.id}`}>
                    {nm(x)}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {loading && !data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="muted">{t("No activity matches.")}</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>{t("When")}</th>
              <th>{t("Who")}</th>
              <th>{t("What")}</th>
              <th>{t("Where")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{dateTime(r.createdAt)}</td>
                <td>{r.actorName || r.actorEmail || (r.actorKind === "platform" ? t("Platform admin") : t("System"))}</td>
                <td>
                  {describe(r)}
                  <small className="muted block">{r.action} · {r.entity}</small>
                </td>
                <td>{placeName(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > 0 && rows.length % PAGE === 0 && (
        <button className="ghost" onClick={() => void more()}>
          {t("Show older")}
        </button>
      )}
    </>
  );
}

const DESCRIBE: Record<string, string> = {
  publish: "Published the menu",
  "publish.availability": "Published a sold-out update",
  rollback: "Restored an earlier menu",
  "approval.request": "Asked for approval",
  "approval.approve": "Approved changes",
  "approval.reject": "Rejected changes",
  "import.accept": "Imported a menu",
  "grant.add": "Gave access",
  "grant.remove": "Removed access",
  "auth.login": "Signed in",
  "auth.password_reset": "Reset their password",
  "auth.password_changed": "Changed their password",
  "auth.invite_accepted": "Accepted their invitation",
  activate_all: "Switched on every dish",
};

function describe(r: Row) {
  const known = DESCRIBE[r.action];
  if (known) return t(known);
  const after = (r.after ?? {}) as Record<string, unknown>;
  if (r.entity === "product" && r.action === "update") return "price" in after ? t("Changed a master price") : t("Edited a dish");
  if (r.entity === "branch_product") return t("Changed a dish at a branch");
  if (r.entity === "branch_option_price") return t("Changed a branch size price");
  return `${r.action.replace(/[._]/g, " ")} ${r.entity.replace(/_/g, " ")}`;
}
