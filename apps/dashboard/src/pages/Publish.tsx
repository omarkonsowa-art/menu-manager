import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { usePreviewPage } from "../guestPreview";
import { ApiError, api, get, type ChangeCategory, type DraftPreview, type Publication, type QrCode, type ScheduledRelease } from "../api";
import { useConfirm } from "../Confirm";
import { countFor } from "../UnpublishedChanges";
import { APPROVAL_PILL, approvalState } from "../approvalState";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, CopyButton, Loading, Notice, dateTime, useAction, useLoad } from "../ui";
import { locale, nm, t, tn, trLine, tx } from "../i18n";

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
  const changes = useLoad(() => countFor(branchId!, true), [branchId]);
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

  // The toggle above picks the language; the page's own toggle is shown but does nothing.
  const page = usePreviewPage();
  const html = useMemo(() => (preview.data ? page(preview.data, lang, preview.data.view ? new Date(preview.data.view.at) : new Date()) : ""), [preview.data, lang, page]);

  const refresh = async () => {
    await Promise.all([changes.reload(), preview.reload(), history.reload(), scheduled.reload()]);
  };

  // A release that is due (or running) is watched until it has gone live or failed, so the page
  // never keeps saying "Scheduled" after the menu changed. Releases run within a minute of their time.
  // Each release is watched on its own, so one that stays overdue doesn't stop the page following later ones.
  const dueKey = (scheduled.data ?? [])
    .filter((r) => r.status === "scheduled" || r.status === "running")
    .map((r) => Date.parse(r.scheduledAt))
    .join(",");
  useEffect(() => {
    const due = dueKey ? dueKey.split(",").map(Number) : [];
    if (!due.length) return;
    const tick = () => {
      const now = Date.now();
      if (document.visibilityState === "visible" && due.some((at) => now >= at && now < at + WATCH_MS)) void refresh();
    };
    const timer = setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dueKey, branchId]);

  const publish = async () => {
    setResult(null);
    try {
      const r = await api<{ unchanged?: boolean; selfApproved?: boolean }>("POST", `/branches/${branchId}/publish`);
      setResult(r.unchanged ? t("Nothing new to publish. Guests already see this menu.") : r.selfApproved ? t("Published. Your approval was recorded in the activity log.") : t("Published. New visits see it now, and menus already open on phones update within about a minute."));
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.body.problems)) {
        setError(t("Fix the problems listed under the changes before publishing."));
        await changes.reload();
      } else if (e instanceof ApiError && e.status === 409) {
        setError(t("These changes need someone else's approval before they can go live. Ask for approval below."));
        await changes.reload();
      } else setError(e instanceof Error ? e.message : String(e));
    }
  };

  const schedule = async () => {
    setResult(null);
    if (!later) return setError(t("Pick a date and time first."));
    try {
      const at = zonedToUtc(later, SCHEDULE_TZ);
      await api("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
      setResult(t("Scheduled for {time} (Cairo time). Edits you make from now on stay in the draft and don't go out with it.", { time: cairoTime(at.toISOString()) }));
      setLater(null);
      await scheduled.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.body.problems)) setError(t("Fix the problems listed under the changes before scheduling."));
      else if (e instanceof ApiError && e.status === 409) setError(t("These changes need someone else's approval before they can be scheduled. Ask for approval below."));
      else setError(e instanceof Error ? e.message : String(e));
      await changes.reload();
    }
  };

  const cancelRelease = async (id: string) => {
    if (await run(() => api("POST", `/scheduled-releases/${id}/cancel`))) {
      setResult(t("Scheduled release cancelled."));
      await scheduled.reload();
    }
  };

  const discard = async () => {
    setResult(null);
    const ok = await ask({
      title: branch ? t("Discard unpublished changes at {branch}?", { branch: nm(branch) }) : t("Discard unpublished changes at this branch?"),
      body: (
        <>
          <p>{t("Which dishes this branch sells, its own prices and its menus go back to what guests see now. Sold-out dishes stay sold out.")}</p>
          <p className="muted small">{t("Brand-wide edits (Master Catalog, offers and banners) are shared by every branch, so they stay. Undo catalog edits from Catalog history.")}</p>
        </>
      ),
      confirmLabel: t("Discard changes"),
      danger: true,
    });
    if (!ok) return;
    const r = await run(() => api<{ remaining: number }>("POST", `/branches/${branchId}/discard`));
    if (!r) return;
    setResult(
      r.remaining === 0
        ? t("Changes discarded. The draft matches what guests see now.")
        : tn(
            r.remaining,
            "This branch's own changes were discarded. {n} brand-wide change is still waiting (Master Catalog, offers or banners), because it's shared by every branch.",
            "This branch's own changes were discarded. {n} brand-wide changes are still waiting (Master Catalog, offers or banners), because they're shared by every branch.",
          ),
    );
    await refresh();
  };

  const requestApproval = async () => {
    const r = await run(() => api<{ notified?: number }>("POST", `/branches/${branchId}/approval-requests`, { note }));
    if (r) {
      setResult(r.notified ? tn(r.notified, "Approval requested. {n} person was emailed.", "Approval requested. {n} people were emailed.") : t("Approval requested."));
      setNote("");
      await changes.reload();
    }
  };

  const c = changes.data;
  // Offer prices recalculated after a price edit are listed under that edit, marked as calculated, so one
  // price change doesn't read as two. They stay counted in their own category for approval.
  const edited = new Set((c?.changes ?? []).filter((ch) => !ch.calculated && ch.productId).map((ch) => ch.productId));
  const calculatedFor = (productId?: string) => (productId ? (c?.changes ?? []).filter((ch) => ch.calculated && ch.productId === productId) : []);
  const byCategory = new Map<ChangeCategory, { text: string; under: string[] }[]>();
  for (const cat of c?.categories ?? []) byCategory.set(cat, []);
  for (const ch of c?.changes ?? []) {
    if (!byCategory.has(ch.category)) byCategory.set(ch.category, []);
    if (ch.calculated && edited.has(ch.productId)) continue;
    byCategory.get(ch.category)!.push({ text: ch.text, under: ch.calculated ? [] : calculatedFor(ch.productId).map((x) => x.text) });
  }
  // A product's calculated lines are shown once, under its first edit.
  const shownUnder = new Set<string>();
  for (const lines of byCategory.values())
    for (const l of lines) {
      l.under = l.under.filter((u) => !shownUnder.has(u));
      l.under.forEach((u) => shownUnder.add(u));
    }
  const request = c?.approvalRequest;
  // Approval is needed and this person can't give it: publishing would only be refused, so the page
  // offers asking for approval instead. Owners (or anyone a rule lets approve their own changes) just publish.
  const awaitsApproval = !!c && c.needsApproval.length > 0 && !c.selfApproves && request?.status !== "approved";
  const approval = c ? approvalState(c) : "none";
  const last = c?.lastRequest;
  const live = history.data?.find((p) => p.id === c?.livePublicationId);
  const problems = c?.problems ?? [];
  const warnings = c?.warnings ?? [];
  const view = preview.data?.view;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Preview & Publish")}</h1>
          <p className="muted">{t("{branch}: check the draft, then make it live for guests.", { branch: nm(branch) })}</p>
          {live && (
            <p className="muted small">
              <span className="pill ok">{t("Live")}</span> {t("Guests see the menu published {time} ({kind}).", { time: dateTime(live.createdAt), kind: kindLabel(live) })}
            </p>
          )}
        </div>
      </div>
      <Notice kind="success">{result}</Notice>
      <Notice kind="error">{error}</Notice>
      <div className="publish-grid">
        <div className="stack">
          <section className="card">
            <h2>{t("Changes waiting to go live")}</h2>
            {changes.error && <Notice kind="error">{changes.error}</Notice>}
            {problems.length > 0 && (
              <Notice kind="error">
                <strong>{t("Fix these before publishing:")}</strong>
                <ul className="problems">
                  {problems.map((p, i) => (
                    <li key={i}>{trLine(p)}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {warnings.length > 0 && (
              <Notice kind="warning">
                <strong>{t("Check these offers:")}</strong>
                <ul className="problems">
                  {[...new Set(warnings.map((w) => w.text))].slice(0, 15).map((w, i) => (
                    <li key={i}>{trLine(w)}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {c?.untranslated && c.untranslated.ar + c.untranslated.en > 0 && (
              <Notice kind="info">
                {c.untranslated.ar > 0 && tn(c.untranslated.ar, "{n} name or description has no Arabic, so guests reading Arabic see the English.", "{n} names or descriptions have no Arabic, so guests reading Arabic see the English.")}{" "}
                {c.untranslated.en > 0 && tn(c.untranslated.en, "{n} name or description has no English, so guests reading English see the Arabic.", "{n} names or descriptions have no English, so guests reading English see the Arabic.")}{" "}
                {branch && can("catalog.edit") && <Link to={`/brands/${branch.brandId}/translations`}>{t("Fill in translations")}</Link>}
              </Notice>
            )}
            {!c ? (
              <Loading />
            ) : c.changes.length === 0 ? (
              <p className="muted">{t("None. The published menu already matches the draft.")}</p>
            ) : (
              <>
                {[...byCategory.entries()].map(([cat, lines]) => (
                  <div key={cat} className="change-group">
                    <h3>
                      {CATEGORY_LABELS[cat] ? t(CATEGORY_LABELS[cat]) : cat} {c.needsApproval.includes(cat) && approval !== "none" && <span className={`pill ${APPROVAL_PILL[approval].tone}`}>{t(APPROVAL_PILL[approval].label)}</span>}
                    </h3>
                    {!lines.length && <p className="muted small">{t("Offer prices recalculated from the price changes above.")}</p>}
                    <ul>
                      {lines.slice(0, 30).map((line, i) => (
                        <li key={i}>
                          {trLine(line.text)}
                          {line.under.length > 0 && (
                            <ul className="calculated">
                              {line.under.map((u, j) => (
                                <li key={j}>
                                  {trLine(u)} <span className="pill">{t("Calculated")}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                      {lines.length > 30 && <li className="muted">{t("and {n} more", { n: lines.length - 30 })}</li>}
                    </ul>
                  </div>
                ))}
                {request?.status === "pending" && (
                  <Notice kind="warning">
                    {tx("Approval requested {when}. Waiting for a decision. {link}", { when: dateTime(request.createdAt), link: <Link to={`/approvals/${request.id}`}>{t("View request")}</Link> })}
                  </Notice>
                )}
                {request?.status === "approved" && <Notice kind="success">{t("Approved. Ready to publish.")}</Notice>}
                {/* An Owner (self-approver) still sees why someone else's request was turned down. */}
                {(approval === "rejected" || (approval === "self" && last?.status === "rejected")) && last && (
                  <Notice kind="warning">
                    {tx("Approval was rejected {when}. {link}", { when: dateTime(last.decidedAt ?? last.createdAt), link: <Link to={`/approvals/${last.id}`}>{t("View request")}</Link> })}
                    {last.reason && <div>{t("Reason: {reason}", { reason: last.reason })}</div>}
                    {approval === "rejected" && <div className="muted small">{t("Change the draft if needed, then ask for approval again.")}</div>}
                  </Notice>
                )}
                {approval === "expired" && last && (
                  <Notice kind="warning">
                    {tx("Changes were edited after approval was asked for, so that approval no longer applies. Ask for approval again. {link}", { link: <Link to={`/approvals/${last.id}`}>{t("View request")}</Link> })}
                  </Notice>
                )}
                {awaitsApproval && !request && problems.length === 0 && (
                  <div className="stack">
                    <label>
                      {t("Note for the approver (optional)")}
                      <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("For example: new supplier prices from Monday")} />
                    </label>
                    <div className="row-end">
                      <button className="primary" disabled={busy} onClick={() => void requestApproval()}>
                        {t("Ask for approval")}
                      </button>
                    </div>
                  </div>
                )}
                {c.selfApproves && request?.status !== "approved" && can("publish") && (
                  <p className="muted small">{t("These changes need approval. You can approve them yourself: publishing records your approval in the activity log.")}</p>
                )}
                {can("publish") && !awaitsApproval && (
                  <div className="row-end">
                    <button className="primary" disabled={busy || problems.length > 0} onClick={() => void publish()}>
                      {t("Publish to guests")}
                    </button>
                    {later === null && (
                      <button disabled={busy || problems.length > 0} onClick={() => setLater("")}>
                        {t("Schedule for later")}
                      </button>
                    )}
                  </div>
                )}
                {can("publish") && !awaitsApproval && later !== null && (
                  <div className="stack">
                    <label>
                      {t("Go live at (Cairo time)")}
                      <input type="datetime-local" value={later} min={cairoInputNow()} onChange={(e) => setLater(e.target.value)} />
                    </label>
                    <p className="muted small">{t("The menu is locked as it is now. Edits made after scheduling stay in the draft for a later publish.")}</p>
                    <div className="row-end">
                      <button className="primary" disabled={busy || !later || problems.length > 0} onClick={() => void schedule()}>
                        {t("Schedule")}
                      </button>
                      <button className="ghost" onClick={() => setLater(null)}>
                        {t("Cancel")}
                      </button>
                    </div>
                  </div>
                )}
                {can("menu.rollback") && c.livePublicationId && (
                  <div className="discard-row">
                    <p className="muted small">{t("Changed your mind? Put this branch back to what guests see now.")}</p>
                    <button className="ghost danger" disabled={busy} onClick={() => void discard()}>
                      {t("Discard changes…")}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>

          {(scheduled.data?.length ?? 0) > 0 && (
            <section className="card">
              <h2>{t("Scheduled releases")}</h2>
              <p className="muted small">{t("Times are Cairo time. Permissions, approvals and the menu are checked again just before each goes live.")}</p>
              <table className="table">
                <tbody>
                  {scheduled.data!.slice(0, 10).map((r) => (
                    <tr key={r.id}>
                      <td>{cairoTime(r.scheduledAt)}</td>
                      <td>
                        <span className={`pill ${RELEASE_STATUS[r.status].tone}`}>{t(RELEASE_STATUS[r.status].label)}</span>
                        {r.ranAt && (r.status === "published" || r.status === "late_published") && <div className="muted small">{t("Went live {time}", { time: cairoTime(r.ranAt) })}</div>}
                        {r.reason && <div className="muted small">{r.reason}</div>}
                        {r.scheduledByName && <div className="muted small">{t("Scheduled by {name}", { name: r.scheduledByName })}</div>}
                      </td>
                      <td className="actions">
                        {r.canCancel && (
                          <button className="ghost" disabled={busy} onClick={() => void cancelRelease(r.id)}>
                            {t("Cancel")}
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
              <h2>{t("QR links")}</h2>
              <Link to={`/branches/${branchId}/qr`}>{t("Table codes and printing")}</Link>
            </div>
            <p className="muted">{t("Printed codes always open the latest published menu, so they never need reprinting.")}</p>
            {qr.data?.filter((q) => q.active && !q.table).map((q) => (
              <div key={q.token} className="qr-row">
                <span>{q.label || t("QR link")}</span>
                <a href={q.url} target="_blank" rel="noreferrer">
                  {q.url}
                </a>
                <CopyButton text={q.url} />
              </div>
            ))}
          </section>

          <section className="card">
            <div className="preview-head">
              <h2>{t("Published versions")}</h2>
              <Link to={`/branches/${branchId}/history`}>{t("All versions and going back")}</Link>
            </div>
            {!history.data ? (
              <Loading />
            ) : history.data.length === 0 ? (
              <p className="muted">{t("Not published yet.")}</p>
            ) : (
              <table className="table">
                <tbody>
                  {history.data.slice(0, 5).map((p) => (
                    <tr key={p.id}>
                      <td>{dateTime(p.createdAt)}</td>
                      <td>
                        {kindLabel(p)}
                        {p.id === c?.livePublicationId && <span className="pill ok">{t("Live")}</span>}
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
            <h2>{t("Draft preview")}</h2>
            <div className="segmented" role="group" aria-label={t("Preview language")}>
              <button className={lang === "ar" ? "on" : ""} aria-pressed={lang === "ar"} onClick={() => setLang("ar")}>
                العربية
              </button>
              <button className={lang === "en" ? "on" : ""} aria-pressed={lang === "en"} onClick={() => setLang("en")}>
                English
              </button>
            </div>
          </div>
          <div className="phone">
            {preview.error ? <Notice kind="error">{preview.error}</Notice> : preview.data ? <iframe title={t("Draft menu preview")} srcDoc={html} sandbox="allow-scripts" /> : <Loading />}
          </div>
          <div className="preview-when">
            <label>
              {t("Show the menu at")}
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            </label>
            {when && (
              <button className="ghost" onClick={() => setWhen("")}>
                {t("Now")}
              </button>
            )}
          </div>
          {view && (
            <p className="muted small">
              {view.menus.length ? `${t("Menus on: {menus}.", { menus: view.menus.map((m) => nm({ nameEn: m.name.en, nameAr: m.name.ar })).join(t(", ")) })} ` : ""}
              {view.nextChange ? `${t("Changes next at {time}.", { time: new Date(view.nextChange).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: view.timezone }) })} ` : ""}
              {t("Times are {zone}.", { zone: view.timezone })}
            </p>
          )}
          <p className="muted small">{t("Exactly what guests will see after publishing, including sold-out labels, branch prices and offers.")}</p>
        </section>
      </div>
    </>
  );
}

/** Scheduled releases are picked and shown in Cairo time (all pilot branches are in Egypt) and stored in UTC. */
export const SCHEDULE_TZ = "Africa/Cairo";

/** How long after a release's time the page keeps checking whether it went live. */
const WATCH_MS = 10 * 60_000;

const kindLabel = (p: Publication) =>
  p.kind === "availability" ? t("Sold-out update") : p.kind === "design" ? t("Design update") : p.kind === "rollback" ? t("Went back to an earlier version") : t("Full publish");

const RELEASE_STATUS: Record<ScheduledRelease["status"], { label: string; tone: string }> = {
  scheduled: { label: "Scheduled", tone: "" },
  running: { label: "Going live", tone: "" },
  published: { label: "Published", tone: "ok" },
  late_published: { label: "Published late", tone: "warn" },
  failed: { label: "Didn't go live", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "" },
};

export const cairoTime = (iso: string) => new Date(iso).toLocaleString(locale(), { timeZone: SCHEDULE_TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Now in Cairo as a datetime-local value, so the picker doesn't offer past times. */
export function cairoInputNow(): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: SCHEDULE_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** A wall-clock time in a time zone ("2026-10-09T09:00" in Africa/Cairo) as an instant. */
export function zonedToUtc(local: string, timeZone: string): Date {
  const guess = new Date(`${local}:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(guess)
      .map((p) => [p.type, p.value]),
  );
  const shown = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}
