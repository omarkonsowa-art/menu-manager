import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { renderMenu } from "@menu/guest/src/render";
import { ApiError, api, get, type ChangeCategory, type DraftPreview, type PendingChanges, type Publication, type QrCode } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, Loading, Notice, dateTime, useAction, useLoad } from "../ui";

/**
 * What the draft changes compared with the live menu, a phone preview of the draft, and publishing
 * (with approval when the change needs it). Also the branch's QR links and publication history.
 */
export function Publish() {
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const changes = useLoad(() => get<PendingChanges>(`/branches/${branchId}/changes`), [branchId]);
  // Empty = now. Otherwise a wall-clock time in the branch's time zone, such as "2026-10-09T09:00".
  const [when, setWhen] = useState("");
  const preview = useLoad(async () => {
    const draft = await get<DraftPreview>(`/branches/${branchId}/preview`);
    if (!when) return draft;
    const at = zonedToUtc(when, draft.branch.timezone ?? "Africa/Cairo");
    return get<DraftPreview>(`/branches/${branchId}/preview?at=${encodeURIComponent(at.toISOString())}`);
  }, [branchId, when]);
  const history = useLoad(() => get<Publication[]>(`/branches/${branchId}/publications`), [branchId]);
  const qr = useLoad(() => get<QrCode[]>(`/branches/${branchId}/qr`), [branchId]);
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();

  // The guest page's own language link would navigate the frame away; the toggle above replaces it.
  const html = useMemo(
    () =>
      preview.data
        ? renderMenu(preview.data, lang, "preview", preview.data.view ? new Date(preview.data.view.at) : new Date()).replace("</head>", "<style>.lang{visibility:hidden}</style></head>")
        : "",
    [preview.data, lang],
  );

  const refresh = async () => {
    await Promise.all([changes.reload(), preview.reload(), history.reload()]);
  };

  const publish = async () => {
    setResult(null);
    try {
      const r = await api<{ unchanged?: boolean; selfApproved?: boolean }>("POST", `/branches/${branchId}/publish`);
      setResult(r.unchanged ? "Nothing new to publish. Guests already see this menu." : r.selfApproved ? "Published. Your approval was recorded in the activity log." : "Published. Guests see the new menu now.");
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.body.problems)) {
        setError("Fix the problems listed under the changes before publishing.");
        await changes.reload();
      } else if (e instanceof ApiError && e.status === 409) {
        setError("These changes need someone else's approval before they can go live. Ask for approval below.");
        await changes.reload();
      } else setError(e instanceof Error ? e.message : String(e));
    }
  };

  const requestApproval = async () => {
    const r = await run(() => api<{ notified?: number }>("POST", `/branches/${branchId}/approval-requests`, { note }));
    if (r) {
      setResult(r.notified ? `Approval requested. ${r.notified} ${r.notified === 1 ? "person was" : "people were"} emailed.` : "Approval requested.");
      setNote("");
      await changes.reload();
    }
  };

  const rollback = async (p: Publication) => {
    if (!confirm(`Show guests the menu published ${dateTime(p.createdAt)} again?`)) return;
    if (await run(() => api("POST", `/branches/${branchId}/rollback`, { publicationId: p.id }))) {
      setResult(`Guests now see the menu from ${dateTime(p.createdAt)}.`);
      await refresh();
    }
  };

  const c = changes.data;
  const byCategory = new Map<ChangeCategory, string[]>();
  for (const ch of c?.changes ?? []) byCategory.set(ch.category, [...(byCategory.get(ch.category) ?? []), ch.text]);
  const request = c?.approvalRequest;
  const problems = c?.problems ?? [];
  const warnings = c?.warnings ?? [];
  const view = preview.data?.view;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Preview and publish</h1>
          <p className="muted">{branch?.nameEn}: check the draft, then make it live for guests.</p>
        </div>
      </div>
      <Notice kind="success">{result}</Notice>
      <Notice kind="error">{error}</Notice>
      <div className="publish-grid">
        <div className="stack">
          <section className="card">
            <h2>Changes waiting to go live</h2>
            {changes.error && <Notice kind="error">{changes.error}</Notice>}
            {problems.length > 0 && (
              <Notice kind="error">
                <strong>Fix these before publishing:</strong>
                <ul className="problems">
                  {problems.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {warnings.length > 0 && (
              <Notice kind="warning">
                <strong>Check these offers:</strong>
                <ul className="problems">
                  {[...new Set(warnings.map((w) => w.text))].slice(0, 15).map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {!c ? (
              <Loading />
            ) : c.changes.length === 0 ? (
              <p className="muted">None. Guests see the current draft.</p>
            ) : (
              <>
                {[...byCategory.entries()].map(([cat, lines]) => (
                  <div key={cat} className="change-group">
                    <h3>
                      {CATEGORY_LABELS[cat] ?? cat} {c.needsApproval.includes(cat) && <span className="pill warn">Needs approval</span>}
                    </h3>
                    <ul>
                      {lines.slice(0, 30).map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                      {lines.length > 30 && <li className="muted">and {lines.length - 30} more</li>}
                    </ul>
                  </div>
                ))}
                {request?.status === "pending" && (
                  <Notice kind="warning">
                    Approval requested {dateTime(request.createdAt)}. Waiting for a decision. <Link to={`/approvals/${request.id}`}>View request</Link>
                  </Notice>
                )}
                {request?.status === "approved" && <Notice kind="success">Approved. Ready to publish.</Notice>}
                {c.needsApproval.length > 0 && !request && problems.length === 0 && (
                  <div className="stack">
                    <label>
                      Note for the approver (optional)
                      <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: new supplier prices from Monday" />
                    </label>
                    <button disabled={busy} onClick={() => void requestApproval()}>
                      Ask for approval
                    </button>
                  </div>
                )}
                {can("publish") && (
                  <button className="primary" disabled={busy || problems.length > 0} onClick={() => void publish()}>
                    Publish to guests
                  </button>
                )}
              </>
            )}
          </section>

          <section className="card">
            <div className="preview-head">
              <h2>QR links</h2>
              <Link to={`/branches/${branchId}/qr`}>Table codes and printing</Link>
            </div>
            <p className="muted">Printed codes always open the latest published menu, so they never need reprinting.</p>
            {qr.data?.filter((q) => q.active && !q.table).map((q) => (
              <div key={q.token} className="qr-row">
                <span>{q.label || "QR link"}</span>
                <a href={q.url} target="_blank" rel="noreferrer">
                  {q.url}
                </a>
                <button className="ghost" onClick={() => void navigator.clipboard?.writeText(q.url)}>
                  Copy
                </button>
              </div>
            ))}
          </section>

          <section className="card">
            <h2>Published versions</h2>
            {!history.data ? (
              <Loading />
            ) : history.data.length === 0 ? (
              <p className="muted">Not published yet.</p>
            ) : (
              <table className="table">
                <tbody>
                  {history.data.slice(0, 15).map((p, i) => (
                    <tr key={p.id}>
                      <td>{dateTime(p.createdAt)}</td>
                      <td>
                        {p.kind === "availability" ? "Sold-out update" : "Full publish"}
                        {p.id === c?.livePublicationId && <span className="pill ok">Live</span>}
                      </td>
                      <td className="actions">
                        {i > 0 && can("menu.rollback") && p.id !== c?.livePublicationId && (
                          <button className="ghost" disabled={busy} onClick={() => void rollback(p)}>
                            Restore
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <section className="preview">
          <div className="preview-head">
            <h2>Draft preview</h2>
            <div className="segmented" role="group" aria-label="Preview language">
              <button className={lang === "ar" ? "on" : ""} aria-pressed={lang === "ar"} onClick={() => setLang("ar")}>
                العربية
              </button>
              <button className={lang === "en" ? "on" : ""} aria-pressed={lang === "en"} onClick={() => setLang("en")}>
                English
              </button>
            </div>
          </div>
          <div className="phone">
            {preview.error ? <Notice kind="error">{preview.error}</Notice> : preview.data ? <iframe title="Draft menu preview" srcDoc={html} sandbox="allow-scripts" /> : <Loading />}
          </div>
          <div className="preview-when">
            <label>
              Show the menu at
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            </label>
            {when && (
              <button className="ghost" onClick={() => setWhen("")}>
                Now
              </button>
            )}
          </div>
          {view && (
            <p className="muted small">
              {view.menus.length ? `Menus on: ${view.menus.map((m) => m.name.en || m.name.ar).join(", ")}. ` : ""}
              {view.nextChange ? `Changes next at ${new Date(view.nextChange).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: view.timezone })}. ` : ""}
              Times are {view.timezone}.
            </p>
          )}
          <p className="muted small">Exactly what guests will see after publishing, including sold-out labels, branch prices and offers.</p>
        </section>
      </div>
    </>
  );
}

/** A wall-clock time in a time zone ("2026-10-09T09:00" in Africa/Cairo) as an instant. */
function zonedToUtc(local: string, timeZone: string): Date {
  const guess = new Date(`${local}:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(guess)
      .map((p) => [p.type, p.value]),
  );
  const shown = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}
