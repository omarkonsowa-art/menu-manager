import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, get, type ApprovalRequest, type Member } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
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
    if (id === me?.user.id) return "You";
    const m = data?.find((x) => x.user.id === id);
    return m ? m.user.name || m.user.email : "A teammate";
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
      setDone(`${approve ? "Approved" : "Rejected"} ${ok} request${ok === 1 ? "" : "s"}.${failed.length ? ` ${failed.length} couldn't be: ${[...new Set(failed.map((x) => x.error))].join("; ")}` : ""}`);
      setPicked([]);
      setReason("");
      await reload();
    }
  };
  const { branches, brands } = useOrg();
  const nameOf = usePeople();
  const branchName = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? `${brands.find((x) => x.id === b.brandId)?.nameEn ?? ""} · ${b.nameEn}` : "A branch";
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p className="muted">Changes waiting for a second person, and the ones you asked for.</p>
        </div>
        <div className="segmented" role="group" aria-label="Show">
          <button className={status === "pending" ? "on" : ""} aria-pressed={status === "pending"} onClick={() => setStatus("pending")}>
            Waiting
          </button>
          <button className={status === "all" ? "on" : ""} aria-pressed={status === "all"} onClick={() => setStatus("all")}>
            All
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
            <span>{picked.length ? `${picked.length} chosen` : "Choose all you can decide"}</span>
          </label>
          {picked.length > 0 && (
            <>
              <input aria-label="Reason (optional)" placeholder="Reason (optional, sent to the people who asked)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="ghost danger" disabled={action.busy} onClick={() => void decideMany(false)}>
                Reject {picked.length}
              </button>
              <button className="primary" disabled={action.busy} onClick={() => void decideMany(true)}>
                Approve {picked.length}
              </button>
            </>
          )}
        </div>
      )}
      {!data ? (
        <Loading />
      ) : data.length === 0 ? (
        <p className="muted">{status === "pending" ? "Nothing is waiting for approval." : "No approval requests yet."}</p>
      ) : (
        <ul className="request-list">
          {data.map((r) => (
            <li key={r.id} className={`card${decidable.length > 1 && decidable.includes(r) ? " pickable" : ""}`}>
              {decidable.length > 1 && decidable.includes(r) && (
                <input
                  type="checkbox"
                  className="pick"
                  aria-label="Choose this request"
                  checked={picked.includes(r.id)}
                  onChange={() => setPicked((ids) => (ids.includes(r.id) ? ids.filter((x) => x !== r.id) : [...ids, r.id]))}
                />
              )}
              <Link to={`/approvals/${r.id}`} className="request-link">
                <strong>
                  {branchName(r.branchId)}
                  {r.kind === "rollback" && <span className="muted">: go back to an earlier version</span>}
                </strong>
                <span className={`pill ${r.status === "pending" ? "warn" : r.status === "approved" || r.status === "published" ? "ok" : ""}`}>{STATUS_LABEL[r.status]}</span>
                <span className="muted">
                  {r.categories.map((c) => CATEGORY_LABELS[c] ?? c).join(", ")} · {r.changes.length} change{r.changes.length === 1 ? "" : "s"} · asked by {nameOf(r.requestedBy)} {dateTime(r.createdAt)}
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
  if (!data) return <Notice kind="error">This request doesn't exist or isn't yours to see.</Notice>;

  const decide = async (approve: boolean) => {
    const r = await action.run(() => api("POST", `/approval-requests/${data.id}/${approve ? "approve" : "reject"}`, { reason }));
    if (r) {
      setDone(
        approve
          ? data.kind === "rollback"
            ? "Approved. Anyone who can go back on this branch can now do it."
            : "Approved. Anyone who can publish this branch can now make it live."
          : "Rejected. The person who asked has been told.",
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
            <Link to="/approvals">← Approvals</Link>
          </p>
          <h1>
            {branch ? `${branch.nameEn}: ` : ""}
            {data.kind === "rollback" ? "going back to an earlier version" : "approval request"}
          </h1>
          <p className="muted">
            Asked by {nameOf(data.requestedBy)} {dateTime(data.createdAt)} · <span className="pill">{STATUS_LABEL[data.status]}</span>
          </p>
        </div>
      </div>
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{action.error}</Notice>
      {data.note && (
        <section className="card">
          <h2>Note</h2>
          <p>{data.note}</p>
        </section>
      )}
      <section className="card">
        <h2>Changes</h2>
        <ul>
          {data.changes.map((c, i) => (
            <li key={i}>
              <span className="muted">{CATEGORY_LABELS[c.category] ?? c.category}:</span> {c.text}
            </li>
          ))}
        </ul>
      </section>
      {data.status === "pending" && !mine && (
        <section className="card stack">
          <label>
            Reason (optional, sent to the person who asked)
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="row-end">
            <button className="ghost danger" disabled={action.busy} onClick={() => void decide(false)}>
              Reject
            </button>
            <button className="primary" disabled={action.busy} onClick={() => void decide(true)}>
              Approve
            </button>
          </div>
          <small className="muted">If anything in these changes is edited after you approve, it has to be approved again.</small>
        </section>
      )}
      {data.status === "pending" && mine && <Notice>Waiting for someone else to approve. You'll get an email when they decide.</Notice>}
      {(data.status === "approved" || data.status === "rejected") && data.reason && <Notice>Reason: {data.reason}</Notice>}
      {data.status === "approved" && branch && data.kind !== "rollback" && (
        <button className="primary" onClick={() => navigate(`/branches/${branch.id}/publish`)}>
          Go to publish
        </button>
      )}
      {data.status === "approved" && branch && data.kind === "rollback" && data.targetPublicationId && can("menu.rollback") && (
        <button
          className="primary"
          disabled={action.busy}
          onClick={async () => {
            const r = await action.run(() => api("POST", `/branches/${branch.id}/rollback`, { publicationId: data.targetPublicationId }));
            if (r) {
              setDone("Gone back. Guests see that version again now.");
              await reload();
            }
          }}
        >
          Go back now
        </button>
      )}
      {data.status === "published" && branch && data.kind === "rollback" && <Link to={`/branches/${branch.id}/history`}>See the version history</Link>}
    </>
  );
}
