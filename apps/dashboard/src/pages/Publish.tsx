import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { renderMenu } from "@menu/guest/src/render";
import { ApiError, api, get, type ChangeCategory, type DraftPreview, type PendingChanges, type Publication, type QrCode, type ScheduledRelease } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, CopyButton, Loading, Notice, dateTime, useAction, useLoad } from "../ui";

/**
 * What the draft changes compared with the live menu, a phone preview of the draft, and publishing
 * (with approval when the change needs it). Also the branch's QR links and publication history.
 */
export function Publish() {
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const ask = useConfirm();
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
  const scheduled = useLoad(() => get<ScheduledRelease[]>(`/branches/${branchId}/scheduled-releases`), [branchId]);
  // "Schedule for later": a wall-clock time in Cairo, such as "2026-10-09T09:00"; sent as UTC.
  const [later, setLater] = useState<string | null>(() => (window.location.hash === "#schedule" ? "" : null));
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
    await Promise.all([changes.reload(), preview.reload(), history.reload(), scheduled.reload()]);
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

  const schedule = async () => {
    setResult(null);
    if (!later) return setError("Pick a date and time first.");
    try {
      const at = zonedToUtc(later, SCHEDULE_TZ);
      await api("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
      setResult(`Scheduled for ${cairoTime(at.toISOString())} (Cairo time). Edits you make from now on stay in the draft and don't go out with it.`);
      setLater(null);
      await scheduled.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.body.problems)) setError("Fix the problems listed under the changes before scheduling.");
      else if (e instanceof ApiError && e.status === 409) setError("These changes need someone else's approval before they can be scheduled. Ask for approval below.");
      else setError(e instanceof Error ? e.message : String(e));
      await changes.reload();
    }
  };

  const cancelRelease = async (id: string) => {
    if (await run(() => api("POST", `/scheduled-releases/${id}/cancel`))) {
      setResult("Scheduled release cancelled.");
      await scheduled.reload();
    }
  };

  const discard = async () => {
    setResult(null);
    const ok = await ask({
      title: `Discard unpublished changes at ${branch?.nameEn ?? "this branch"}?`,
      body: (
        <>
          <p>Which dishes this branch sells, its own prices and its menus go back to what guests see now. Sold-out dishes stay sold out.</p>
          <p className="muted small">Brand-wide edits (Master Catalog, offers and design) are shared by every branch, so they stay. Undo catalog edits from Catalog history.</p>
        </>
      ),
      confirmLabel: "Discard changes",
      danger: true,
    });
    if (!ok) return;
    const r = await run(() => api<{ remaining: number }>("POST", `/branches/${branchId}/discard`));
    if (!r) return;
    setResult(
      r.remaining === 0
        ? "Changes discarded. The draft matches what guests see now."
        : `This branch's own changes were discarded. ${r.remaining} brand-wide ${r.remaining === 1 ? "change is" : "changes are"} still waiting (Master Catalog, offers or design), because ${r.remaining === 1 ? "it's" : "they're"} shared by every branch.`,
    );
    await refresh();
  };

  const requestApproval = async () => {
    const r = await run(() => api<{ notified?: number }>("POST", `/branches/${branchId}/approval-requests`, { note }));
    if (r) {
      setResult(r.notified ? `Approval requested. ${r.notified} ${r.notified === 1 ? "person was" : "people were"} emailed.` : "Approval requested.");
      setNote("");
      await changes.reload();
    }
  };

  const c = changes.data;
  const byCategory = new Map<ChangeCategory, string[]>();
  for (const ch of c?.changes ?? []) byCategory.set(ch.category, [...(byCategory.get(ch.category) ?? []), ch.text]);
  const request = c?.approvalRequest;
  // Approval is needed and this person can't give it: publishing would only be refused, so the page
  // offers asking for approval instead. Owners (or anyone a rule lets approve their own changes) just publish.
  const awaitsApproval = !!c && c.needsApproval.length > 0 && !c.selfApproves && request?.status !== "approved";
  const problems = c?.problems ?? [];
  const warnings = c?.warnings ?? [];
  const view = preview.data?.view;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Preview &amp; Publish</h1>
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
                {awaitsApproval && !request && problems.length === 0 && (
                  <div className="stack">
                    <label>
                      Note for the approver (optional)
                      <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: new supplier prices from Monday" />
                    </label>
                    <div className="row-end">
                      <button className="primary" disabled={busy} onClick={() => void requestApproval()}>
                        Ask for approval
                      </button>
                    </div>
                  </div>
                )}
                {c.selfApproves && request?.status !== "approved" && can("publish") && (
                  <p className="muted small">These changes need approval. You can approve them yourself: publishing records your approval in the activity log.</p>
                )}
                {can("publish") && !awaitsApproval && (
                  <div className="row-end">
                    <button className="primary" disabled={busy || problems.length > 0} onClick={() => void publish()}>
                      Publish to guests
                    </button>
                    {later === null && (
                      <button disabled={busy || problems.length > 0} onClick={() => setLater("")}>
                        Schedule for later
                      </button>
                    )}
                  </div>
                )}
                {can("publish") && !awaitsApproval && later !== null && (
                  <div className="stack">
                    <label>
                      Go live at (Cairo time)
                      <input type="datetime-local" value={later} min={cairoInputNow()} onChange={(e) => setLater(e.target.value)} />
                    </label>
                    <p className="muted small">The menu is locked as it is now. Edits made after scheduling stay in the draft for a later publish.</p>
                    <div className="row-end">
                      <button className="primary" disabled={busy || !later || problems.length > 0} onClick={() => void schedule()}>
                        Schedule
                      </button>
                      <button className="ghost" onClick={() => setLater(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {can("menu.rollback") && c.livePublicationId && (
                  <div className="discard-row">
                    <p className="muted small">Changed your mind? Put this branch back to what guests see now.</p>
                    <button className="ghost danger" disabled={busy} onClick={() => void discard()}>
                      Discard changes…
                    </button>
                  </div>
                )}
              </>
            )}
          </section>

          {(scheduled.data?.length ?? 0) > 0 && (
            <section className="card">
              <h2>Scheduled releases</h2>
              <p className="muted small">Times are Cairo time. Permissions, approvals and the menu are checked again just before each goes live.</p>
              <table className="table">
                <tbody>
                  {scheduled.data!.slice(0, 10).map((r) => (
                    <tr key={r.id}>
                      <td>{cairoTime(r.scheduledAt)}</td>
                      <td>
                        <span className={`pill ${RELEASE_STATUS[r.status].tone}`}>{RELEASE_STATUS[r.status].label}</span>
                        {r.reason && <div className="muted small">{r.reason}</div>}
                        {r.scheduledByName && <div className="muted small">Scheduled by {r.scheduledByName}</div>}
                      </td>
                      <td className="actions">
                        {r.canCancel && (
                          <button className="ghost" disabled={busy} onClick={() => void cancelRelease(r.id)}>
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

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
                <CopyButton text={q.url} />
              </div>
            ))}
          </section>

          <section className="card">
            <div className="preview-head">
              <h2>Published versions</h2>
              <Link to={`/branches/${branchId}/history`}>All versions and going back</Link>
            </div>
            {!history.data ? (
              <Loading />
            ) : history.data.length === 0 ? (
              <p className="muted">Not published yet.</p>
            ) : (
              <table className="table">
                <tbody>
                  {history.data.slice(0, 5).map((p) => (
                    <tr key={p.id}>
                      <td>{dateTime(p.createdAt)}</td>
                      <td>
                        {p.kind === "availability" ? "Sold-out update" : p.kind === "design" ? "Design update" : p.kind === "rollback" ? "Went back to an earlier version" : "Full publish"}
                        {p.id === c?.livePublicationId && <span className="pill ok">Live</span>}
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

/** Scheduled releases are picked and shown in Cairo time (all pilot branches are in Egypt) and stored in UTC. */
const SCHEDULE_TZ = "Africa/Cairo";

const RELEASE_STATUS: Record<ScheduledRelease["status"], { label: string; tone: string }> = {
  scheduled: { label: "Scheduled", tone: "" },
  running: { label: "Going live", tone: "" },
  published: { label: "Published", tone: "ok" },
  late_published: { label: "Published late", tone: "warn" },
  failed: { label: "Didn't go live", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "" },
};

const cairoTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: SCHEDULE_TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Now in Cairo as a datetime-local value, so the picker doesn't offer past times. */
function cairoInputNow(): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: SCHEDULE_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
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
