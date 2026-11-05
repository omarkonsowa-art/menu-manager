import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, get, type ApprovalRequest, type Member } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { lang, nm, t, tn, tr, trLine } from "../i18n";
import { CATEGORY_LABELS, Loading, Notice, dateTime, useAction, useLoad } from "../ui";

const STATUS_LABEL: Record<ApprovalRequest["status"], string> = {
  pending: "Waiting",
  approved: "Approved",
  rejected: "Rejected",
  stale: "Out of date",
  published: "Published",
};

/** Names for user ids, where the person may see the team list. Falls back to "A teammate". */
function usePeople() {
  const { can, me } = useSession();
  const { data } = useLoad(async () => (can("access.grant") ? get<Member[]>("/team/members") : []), [can]);
  return (id: string | null) => {
    if (!id) return "—";
    if (id === me?.user.id) return t("You");
    const m = data?.find((x) => x.user.id === id);
    return m ? m.user.name || m.user.email : t("A teammate");
  };
}

export function Approvals() {
  const [status, setStatus] = useState<"pending" | "all">("pending");
  const { data, error, reload } = useLoad(() => get<ApprovalRequest[]>(`/approval-requests?status=${status}`), [status]);
  const { me } = useSession();
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  // Requests you could decide: waiting, and asked for by someone else.
  const decidable = (data ?? []).filter((r) => r.status === "pending" && r.requestedBy !== me?.user.id);
  const decideMany = async (approve: boolean) => {
    const r = await action.run(() => api<{ results: { id: string; ok: boolean; error?: string }[] }>("POST", "/approval-requests/decide", { ids: picked, approve, reason }));
    if (r) {
      const ok = r.results.filter((x) => x.ok).length;
      const failed = r.results.filter((x) => !x.ok);
      const summary = approve ? tn(ok, "Approved {n} request.", "Approved {n} requests.") : tn(ok, "Rejected {n} request.", "Rejected {n} requests.");
      setDone(failed.length ? `${summary} ${t("{n} couldn't be: {errors}", { n: failed.length, errors: [...new Set(failed.map((x) => tr(x.error ?? "")))].join("; ") })}` : summary);
      setPicked([]);
      setReason("");
      await reload();
    }
  };
  const { branches, brands } = useOrg();
  const nameOf = usePeople();
  const branchName = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? `${nm(brands.find((x) => x.id === b.brandId))} · ${nm(b)}` : t("A branch");
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Approvals")}</h1>
          <p className="muted">{t("Changes waiting for a second person, and the ones you asked for.")}</p>
          <p className="muted small">{t("Owners can always approve their own changes; it's recorded in the activity log.")}</p>
        </div>
        <div className="segmented" role="group" aria-label={t("Show")}>
          <button className={status === "pending" ? "on" : ""} aria-pressed={status === "pending"} onClick={() => setStatus("pending")}>
            {t("Waiting")}
          </button>
          <button className={status === "all" ? "on" : ""} aria-pressed={status === "all"} onClick={() => setStatus("all")}>
            {t("All")}
          </button>
        </div>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{action.error}</Notice>
      {decidable.length > 1 && (
        <div className="card bulk-decide">
          <label className="check">
            <input
              type="checkbox"
              checked={picked.length === decidable.length}
              onChange={(e) => setPicked(e.target.checked ? decidable.map((r) => r.id) : [])}
            />
            <span>{picked.length ? t("{n} chosen", { n: picked.length }) : t("Choose all you can decide")}</span>
          </label>
          {picked.length > 0 && (
            <>
              <input aria-label={t("Reason (optional)")} placeholder={t("Reason (optional, sent to the people who asked)")} value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="ghost danger" disabled={action.busy} onClick={() => void decideMany(false)}>
                {t("Reject {n}", { n: picked.length })}
              </button>
              <button className="primary" disabled={action.busy} onClick={() => void decideMany(true)}>
                {t("Approve {n}", { n: picked.length })}
              </button>
            </>
          )}
        </div>
      )}
      {!data ? (
        <Loading />
      ) : data.length === 0 ? (
        <p className="muted">{status === "pending" ? t("Nothing is waiting for approval.") : t("No approval requests yet.")}</p>
      ) : (
        <ul className="request-list">
          {data.map((r) => (
            <li key={r.id} className={`card${decidable.length > 1 && decidable.includes(r) ? " pickable" : ""}`}>
              {decidable.length > 1 && decidable.includes(r) && (
                <input
                  type="checkbox"
                  className="pick"
                  aria-label={t("Choose this request")}
                  checked={picked.includes(r.id)}
                  onChange={() => setPicked((ids) => (ids.includes(r.id) ? ids.filter((x) => x !== r.id) : [...ids, r.id]))}
                />
              )}
              <Link to={`/approvals/${r.id}`} className="request-link">
                <strong>
                  {branchName(r.branchId)}
                  {r.kind === "rollback" && <span className="muted">{t(": go back to an earlier version")}</span>}
                </strong>
                <span className={`pill ${r.status === "pending" ? "warn" : r.status === "approved" || r.status === "published" ? "ok" : ""}`}>{t(STATUS_LABEL[r.status])}</span>
                <span className="muted">
                  {r.categories.map((c) => t(CATEGORY_LABELS[c] ?? c)).join(lang() === "ar" ? "، " : ", ")} · {tn(r.changes.length, "{n} change", "{n} changes")} ·{" "}
                  {t("asked by {name} {when}", { name: nameOf(r.requestedBy), when: dateTime(r.createdAt) })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function ApprovalDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { me, can } = useSession();
  const { data, error, loading, reload } = useLoad(async () => (await get<ApprovalRequest[]>("/approval-requests?status=all")).find((r) => r.id === id) ?? null, [id]);
  const { branches } = useOrg();
  const nameOf = usePeople();
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  const branch = useMemo(() => branches.find((b) => b.id === data?.branchId), [branches, data]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (loading && !data) return <Loading />;
  if (!data) return <Notice kind="error">{t("This request doesn't exist or isn't yours to see.")}</Notice>;

  const decide = async (approve: boolean) => {
    const r = await action.run(() => api("POST", `/approval-requests/${data.id}/${approve ? "approve" : "reject"}`, { reason }));
    if (r) {
      setDone(
        approve
          ? data.kind === "rollback"
            ? t("Approved. Anyone who can go back on this branch can now do it.")
            : t("Approved. Anyone who can publish this branch can now make it live.")
          : t("Rejected. The person who asked has been told."),
      );
      await reload();
    }
  };

  const mine = data.requestedBy === me?.user.id;

  return (
    <>
      <div className="page-head">
        <div>
          <p>
            <Link to="/approvals">{t("← Approvals")}</Link>
          </p>
          <h1>
            {branch
              ? data.kind === "rollback"
                ? t("{branch}: going back to an earlier version", { branch: nm(branch) })
                : t("{branch}: approval request", { branch: nm(branch) })
              : data.kind === "rollback"
                ? t("going back to an earlier version")
                : t("approval request")}
          </h1>
          <p className="muted">
            {t("Asked by {name} {when}", { name: nameOf(data.requestedBy), when: dateTime(data.createdAt) })} · <span className="pill">{t(STATUS_LABEL[data.status])}</span>
          </p>
        </div>
      </div>
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{action.error}</Notice>
      {data.note && (
        <section className="card">
          <h2>{t("Note")}</h2>
          <p>{data.note}</p>
        </section>
      )}
      <section className="card">
        <h2>{t("Changes")}</h2>
        <ul>
          {data.changes.map((c, i) => (
            <li key={i}>
              <span className="muted">{t("{category}:", { category: t(CATEGORY_LABELS[c.category] ?? c.category) })}</span> {trLine(c.text)}
            </li>
          ))}
        </ul>
      </section>
      {data.status === "pending" && !mine && (
        <section className="card stack">
          <label>
            {t("Reason (optional, sent to the person who asked)")}
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="row-end">
            <button className="ghost danger" disabled={action.busy} onClick={() => void decide(false)}>
              {t("Reject")}
            </button>
            <button className="primary" disabled={action.busy} onClick={() => void decide(true)}>
              {t("Approve")}
            </button>
          </div>
          <small className="muted">{t("If anything in these changes is edited after you approve, it has to be approved again.")}</small>
        </section>
      )}
      {data.status === "pending" && mine && <Notice>{t("Waiting for someone else to approve. You'll get an email when they decide.")}</Notice>}
      {(data.status === "approved" || data.status === "rejected") && data.reason && <Notice>{t("Reason: {reason}", { reason: data.reason })}</Notice>}
      {data.status === "approved" && branch && data.kind !== "rollback" && (
        <button className="primary" onClick={() => navigate(`/branches/${branch.id}/publish`)}>
          {t("Go to publish")}
        </button>
      )}
      {data.status === "approved" && branch && data.kind === "rollback" && data.targetPublicationId && can("menu.rollback") && (
        <button
          className="primary"
          disabled={action.busy}
          onClick={async () => {
            const r = await action.run(() => api("POST", `/branches/${branch.id}/rollback`, { publicationId: data.targetPublicationId }));
            if (r) {
              setDone(t("Gone back. Guests see that version again now."));
              await reload();
            }
          }}
        >
          {t("Go back now")}
        </button>
      )}
      {data.status === "published" && branch && data.kind === "rollback" && <Link to={`/branches/${branch.id}/history`}>{t("See the version history")}</Link>}
    </>
  );
}
