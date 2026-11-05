import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import type { MenuSnapshot } from "@menu/core";
import { usePreviewPage } from "../guestPreview";
import { ApiError, api, get, type CatalogRestoreResult, type CatalogVersion, type Change, type ChangeCategory, type HistoryEntry, type PublicationKind, type RollbackPlan } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, Loading, Notice, dateTime, useAction, useLoad } from "../ui";
import { nm, t, tn, trLine, tx } from "../i18n";

const KIND_LABEL: Record<PublicationKind, string> = {
  full: "Published",
  availability: "Sold-out update",
  design: "Design update",
  rollback: "Went back",
};

/** Changes grouped by what kind of change they are, the first few of each shown. */
function ChangeList({ changes, needsApproval = [], max = 6 }: { changes: Change[]; needsApproval?: ChangeCategory[]; max?: number }) {
  const [open, setOpen] = useState(false);
  const groups = new Map<ChangeCategory, string[]>();
  for (const c of changes) groups.set(c.category, [...(groups.get(c.category) ?? []), c.text]);
  const total = changes.length;
  let left = open ? Infinity : max;
  return (
    <>
      {[...groups.entries()].map(([cat, lines]) => {
        if (left <= 0) return null;
        const shown = lines.slice(0, left);
        left -= shown.length;
        return (
          <div key={cat} className="change-group">
            <h3>
              {CATEGORY_LABELS[cat] ? t(CATEGORY_LABELS[cat]) : cat} {needsApproval.includes(cat) && <span className="pill warn">{t("Needs approval")}</span>}
            </h3>
            <ul>
              {shown.map((line, i) => (
                <li key={i}>{trLine(line)}</li>
              ))}
            </ul>
          </div>
        );
      })}
      {total > max && (
        <button className="link" onClick={() => setOpen((o) => !o)}>
          {open ? t("Show fewer") : tn(total, "Show {n} change", "Show all {n} changes")}
        </button>
      )}
    </>
  );
}

/**
 * Every version of a branch's menu guests have seen, newest first, with what each one changed.
 * Any earlier version can be previewed and brought back, through approval when what it changes
 * needs it.
 */
export function BranchHistory() {
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const history = useLoad(() => get<HistoryEntry[]>(`/branches/${branchId}/history?limit=100`), [branchId]);
  const [previewing, setPreviewing] = useState<HistoryEntry | null>(null);
  const [goingBack, setGoingBack] = useState<HistoryEntry | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const when = (id: string | null) => {
    const v = history.data?.find((h) => h.id === id);
    return v ? dateTime(v.publishedAt) : t("an earlier version");
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Publishing History")}</h1>
          <p className="muted">{t("{branch}: every menu guests have seen, newest first. You can look at any of them and go back to it.", { branch: nm(branch) })}</p>
        </div>
      </div>
      <Notice kind="success">{result}</Notice>
      {history.error && <Notice kind="error">{history.error}</Notice>}
      {!history.data ? (
        <Loading />
      ) : history.data.length === 0 ? (
        <p className="muted">{t("Not published yet.")}</p>
      ) : (
        <ol className="versions">
          {history.data.map((h) => (
            <li key={h.id} className={`card version${h.live ? " live" : ""}`}>
              <div className="version-head">
                <div>
                  <strong>{dateTime(h.publishedAt)}</strong>
                  <span className="pill">{h.kind === "rollback" ? t("Went back to {when}", { when: when(h.restoredFrom) }) : KIND_LABEL[h.kind] ? t(KIND_LABEL[h.kind]) : h.kind}</span>
                  {h.live && <span className="pill ok">{t("Live now")}</span>}
                  {h.approvalRequestId && <span className="pill">{t("Approved")}</span>}
                  {h.selfApproved && <span className="pill">{t("Self-approved")}</span>}
                  <div className="muted small">{t("by {name}", { name: h.publishedBy.name })}</div>
                </div>
                <div className="row-end">
                  <button className="ghost" onClick={() => setPreviewing(h)}>
                    {t("Preview")}
                  </button>
                  {h.canRestore && can("menu.rollback") && <button onClick={() => setGoingBack(h)}>{t("Go back to this")}</button>}
                </div>
              </div>
              {h.changes.length ? <ChangeList changes={h.changes} /> : <p className="muted small">{t("No changes guests would notice.")}</p>}
            </li>
          ))}
        </ol>
      )}
      {previewing && <VersionPreview branchId={branchId!} version={previewing} onClose={() => setPreviewing(null)} />}
      {goingBack && (
        <GoBack
          branchId={branchId!}
          version={goingBack}
          onClose={() => setGoingBack(null)}
          onDone={async (msg) => {
            setGoingBack(null);
            setResult(msg);
            await history.reload();
          }}
        />
      )}
    </>
  );
}

/** The menu exactly as guests saw it in that version. */
function VersionPreview({ branchId, version, onClose }: { branchId: string; version: HistoryEntry; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ snapshot: MenuSnapshot | null }>(`/branches/${branchId}/history/${version.id}`), [branchId, version.id]);
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const page = usePreviewPage();
  const html = useMemo(() => (data?.snapshot ? page(data.snapshot, lang, new Date(version.publishedAt)) : ""), [data, lang, version.publishedAt, page]);
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("Version preview")}>
        <div className="preview-head">
          <h2>{dateTime(version.publishedAt)}</h2>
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
          {error ? <Notice kind="error">{error}</Notice> : !data ? <Loading /> : data.snapshot ? <iframe title={t("Version preview")} srcDoc={html} sandbox="allow-scripts" /> : <Notice>{t("This version's menu file is no longer stored.")}</Notice>}
        </div>
        <p className="muted small">{t("Offers and menus are shown as they were when this version was published.")}</p>
        <div className="row-end">
          <button className="ghost" onClick={onClose}>
            {t("Close")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Going back: first what it would change on the live menu, then either straight back (nothing
 * needs approval, or you may approve it yourself) or a request for approval.
 */
function GoBack({ branchId, version, onClose, onDone }: { branchId: string; version: HistoryEntry; onClose: () => void; onDone: (msg: string) => void }) {
  const plan = useLoad(() => get<RollbackPlan>(`/branches/${branchId}/rollback/${version.id}`), [branchId, version.id]);
  const [restoreDraft, setRestoreDraft] = useState(true);
  const [note, setNote] = useState("");
  const [needsAsk, setNeedsAsk] = useState(false);
  const { busy, error, setError, run } = useAction();
  const p = plan.data;
  const request = p?.approvalRequest;
  // Known before anything is clicked: going back needs someone else, so the dialog asks for approval.
  const ask = (needsAsk || (!!p?.needsApproval.length && p.selfApproves === false)) && !request;

  const goBack = async () => {
    setError(null);
    try {
      const r = await api<{ unchanged?: boolean; selfApproved?: boolean }>("POST", `/branches/${branchId}/rollback`, { publicationId: version.id, restoreDraft });
      // Going back doesn't touch the brand's catalog draft, so its newer content would return at the next publish.
      const brandWide = p?.categories.some((c) => c === "price.master" || c === "catalog");
      onDone(
        r.unchanged
          ? t("Guests already see this menu.")
          : t("Guests now see the menu from {when}.", { when: dateTime(version.publishedAt) }) +
              (r.selfApproved ? ` ${t("Your approval was recorded in the activity log.")}` : "") +
              (brandWide ? ` ${t("The brand's catalog draft still has the newer dishes and prices. Put it back in Catalog history so the next publish doesn't bring them back.")}` : ""),
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setNeedsAsk(true);
        await plan.reload();
      } else setError(e instanceof Error ? e.message : String(e));
    }
  };
  const requestApproval = async () => {
    const r = await run(() => api<{ notified?: number }>("POST", `/branches/${branchId}/rollback-requests`, { publicationId: version.id, note }));
    if (r) onDone(r.notified ? tn(r.notified, "Approval requested. {n} person was emailed.", "Approval requested. {n} people were emailed.") : t("Approval requested."));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("Go back to this version")}>
        <h2>{t("Go back to {when}", { when: dateTime(version.publishedAt) })}</h2>
        {plan.error && <Notice kind="error">{plan.error}</Notice>}
        {!p ? (
          <Loading />
        ) : (
          <>
            <p className="muted">{t("What guests will see change. Dishes keep today's sold-out state.")}</p>
            {p.changes.length ? <ChangeList changes={p.changes} needsApproval={p.needsApproval} max={12} /> : <p className="muted">{t("Nothing guests would notice.")}</p>}
            <label className="check">
              <input type="checkbox" checked={restoreDraft} onChange={(e) => setRestoreDraft(e.target.checked)} />
              <span>
                {t("Also put this branch's draft back (which dishes it sells and its prices)")}
                <small className="muted"> {t("so the next publish doesn't bring the change back. The brand's catalog stays as it is.")}</small>
              </span>
            </label>
            {request?.status === "pending" && (
              <Notice kind="warning">
                {tx("Approval requested {when}. Waiting for a decision. {link}", { when: dateTime(request.createdAt), link: <Link to={`/approvals/${request.id}`}>{t("View request")}</Link> })}
              </Notice>
            )}
            {request?.status === "approved" && <Notice kind="success">{t("Approved. You can go back now.")}</Notice>}
            {ask && (
              <>
                <Notice kind="warning">{t("Going back changes {categories}, which needs someone else's approval.", { categories: p.needsApproval.map((c) => (CATEGORY_LABELS[c] ? t(CATEGORY_LABELS[c]) : c).toLowerCase()).join(t(", ")) })}</Notice>
                <label>
                  {t("Note for the approver (optional)")}
                  <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("For example: yesterday's prices were wrong")} />
                </label>
              </>
            )}
          </>
        )}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          {p && (ask ? (
            <button className="primary" disabled={busy} onClick={() => void requestApproval()}>
              {t("Ask for approval")}
            </button>
          ) : (
            <button className="primary" disabled={busy || request?.status === "pending"} onClick={() => void run(goBack)}>
              {t("Go back now")}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Versions of the brand's master catalog as its branches published them. Putting one back edits
 * the draft only: each branch shows the changes, with the usual approvals, at its next publish.
 */
export function CatalogHistory() {
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const versions = useLoad(() => get<CatalogVersion[]>(`/brands/${brandId}/catalog/history`), [brandId]);
  const [restoring, setRestoring] = useState<CatalogVersion | null>(null);
  const [result, setResult] = useState<CatalogRestoreResult | null>(null);
  const { busy, error, run } = useAction();
  const mayRestore = can("catalog.edit") && can("price.edit") && can("menu.edit");
  const branchNames = (ids: string[]) => ids.map((id) => nm(branches.find((b) => b.id === id)) || t("A branch")).join(t(", "));
  const brandBranches = branches.filter((b) => b.brandId === brandId);

  const restore = async (v: CatalogVersion) => {
    const r = await run(() => api<CatalogRestoreResult>("POST", `/brands/${brandId}/catalog/restore`, { publicationId: v.publicationId }));
    if (r) {
      setRestoring(null);
      setResult(r);
      await versions.reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Catalog History")}</h1>
          <p className="muted">{t("{brand}: each version of the dishes, prices and sections your branches have published.", { brand: nm(brand) })}</p>
        </div>
      </div>
      {result && (
        <Notice kind="success">
          {t("Catalog put back to {when}: {dishes} and {sections} changed in the draft.", {
            when: dateTime(versions.data?.find((v) => v.publicationId === result.restoredFrom)?.publishedAt),
            dishes: tn(result.dishesChanged.length, "{n} dish", "{n} dishes"),
            sections: tn(result.sectionsChanged.length, "{n} section", "{n} sections"),
          })}
          {result.dishesAddedSince.length + result.sectionsAddedSince.length > 0 &&
            ` ${t("{dishes} and {sections} added since then stay as they are.", {
              dishes: tn(result.dishesAddedSince.length, "{n} dish", "{n} dishes"),
              sections: tn(result.sectionsAddedSince.length, "{n} section", "{n} sections"),
            })}`}{" "}
          {tx("Guests see it after each branch publishes: {branches}.", {
            branches: brandBranches.map((b, i) => (
              <span key={b.id}>
                {i > 0 && t(", ")}
                <Link to={`/branches/${b.id}/publish`}>{nm(b)}</Link>
              </span>
            )),
          })}
        </Notice>
      )}
      {versions.error && <Notice kind="error">{versions.error}</Notice>}
      {!versions.data ? (
        <Loading />
      ) : versions.data.length === 0 ? (
        <p className="muted">{t("No branch has published this brand yet.")}</p>
      ) : (
        <ol className="versions">
          {versions.data.map((v) => (
            <li key={v.publicationId} className="card version">
              <div className="version-head">
                <div>
                  <strong>{dateTime(v.publishedAt)}</strong>
                  {v.matchesDraft && <span className="pill ok">{t("Same as the draft now")}</span>}
                  <div className="muted small">
                    {t("{dishes} in {sections} · published at {branches}", { dishes: tn(v.dishes, "{n} dish", "{n} dishes"), sections: tn(v.sections, "{n} section", "{n} sections"), branches: branchNames(v.branchIds) })}
                  </div>
                </div>
                {mayRestore && !v.matchesDraft && (
                  <div className="row-end">
                    <button onClick={() => setRestoring(v)}>{t("Put the catalog back to this")}</button>
                  </div>
                )}
              </div>
              <ul className="plain-changes">
                {v.changes.slice(0, 8).map((c, i) => (
                  <li key={i}>{trLine(c)}</li>
                ))}
                {v.changes.length > 8 && <li className="muted">{t("and {n} more", { n: v.changes.length - 8 })}</li>}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {restoring && (
        <div className="dialog-backdrop" onClick={() => setRestoring(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("Put the catalog back")}>
            <h2>{t("Put the catalog back to {when}?", { when: dateTime(restoring.publishedAt) })}</h2>
            <p>{t("Dish names, descriptions, photos, prices and option prices, and each section's name, order and dishes go back to how they were then.")}</p>
            <ul className="muted">
              <li>{t("Dishes and sections added since stay as they are.")}</li>
              <li>{t("Only the draft changes. Guests see it after each branch publishes, with the usual approvals for price and catalog changes.")}</li>
            </ul>
            <Notice kind="error">{error}</Notice>
            <div className="row-end">
              <button className="ghost" onClick={() => setRestoring(null)}>
                {t("Cancel")}
              </button>
              <button className="primary" disabled={busy} onClick={() => void restore(restoring)}>
                {busy ? t("Putting it back…") : t("Put it back")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
