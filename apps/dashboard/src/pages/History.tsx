import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import type { MenuSnapshot } from "@menu/core";
import { renderMenu } from "@menu/guest/src/render";
import { ApiError, api, get, type CatalogRestoreResult, type CatalogVersion, type Change, type ChangeCategory, type HistoryEntry, type PublicationKind, type RollbackPlan } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, Loading, Notice, dateTime, useAction, useLoad } from "../ui";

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
              {CATEGORY_LABELS[cat] ?? cat} {needsApproval.includes(cat) && <span className="pill warn">Needs approval</span>}
            </h3>
            <ul>
              {shown.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          </div>
        );
      })}
      {total > max && (
        <button className="link" onClick={() => setOpen((o) => !o)}>
          {open ? "Show fewer" : `Show all ${total} changes`}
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
    return v ? dateTime(v.publishedAt) : "an earlier version";
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Publishing History</h1>
          <p className="muted">{branch?.nameEn}: every menu guests have seen, newest first. You can look at any of them and go back to it.</p>
        </div>
      </div>
      <Notice kind="success">{result}</Notice>
      {history.error && <Notice kind="error">{history.error}</Notice>}
      {!history.data ? (
        <Loading />
      ) : history.data.length === 0 ? (
        <p className="muted">Not published yet.</p>
      ) : (
        <ol className="versions">
          {history.data.map((h) => (
            <li key={h.id} className={`card version${h.live ? " live" : ""}`}>
              <div className="version-head">
                <div>
                  <strong>{dateTime(h.publishedAt)}</strong>
                  <span className="pill">{h.kind === "rollback" ? `Went back to ${when(h.restoredFrom)}` : KIND_LABEL[h.kind] ?? h.kind}</span>
                  {h.live && <span className="pill ok">Live now</span>}
                  {h.approvalRequestId && <span className="pill">Approved</span>}
                  {h.selfApproved && <span className="pill">Self-approved</span>}
                  <div className="muted small">by {h.publishedBy.name}</div>
                </div>
                <div className="row-end">
                  <button className="ghost" onClick={() => setPreviewing(h)}>
                    Preview
                  </button>
                  {h.canRestore && can("menu.rollback") && <button onClick={() => setGoingBack(h)}>Go back to this</button>}
                </div>
              </div>
              {h.changes.length ? <ChangeList changes={h.changes} /> : <p className="muted small">No changes guests would notice.</p>}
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
  const html = useMemo(
    () => (data?.snapshot ? renderMenu(data.snapshot, lang, "preview", new Date(version.publishedAt)).replace("</head>", "<style>.lang{visibility:hidden}</style></head>") : ""),
    [data, lang, version.publishedAt],
  );
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Version preview">
        <div className="preview-head">
          <h2>{dateTime(version.publishedAt)}</h2>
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
          {error ? <Notice kind="error">{error}</Notice> : !data ? <Loading /> : data.snapshot ? <iframe title="Version preview" srcDoc={html} sandbox="allow-scripts" /> : <Notice>This version's menu file is no longer stored.</Notice>}
        </div>
        <p className="muted small">Offers and menus are shown as they were when this version was published.</p>
        <div className="row-end">
          <button className="ghost" onClick={onClose}>
            Close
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
  const ask = needsAsk && !request;

  const goBack = async () => {
    setError(null);
    try {
      const r = await api<{ unchanged?: boolean; selfApproved?: boolean }>("POST", `/branches/${branchId}/rollback`, { publicationId: version.id, restoreDraft });
      // Going back doesn't touch the brand's catalog draft, so its newer content would return at the next publish.
      const brandWide = p?.categories.some((c) => c === "price.master" || c === "catalog");
      onDone(
        r.unchanged
          ? "Guests already see this menu."
          : `Guests now see the menu from ${dateTime(version.publishedAt)}.${r.selfApproved ? " Your approval was recorded in the activity log." : ""}` +
              (brandWide ? " The brand's catalog draft still has the newer dishes and prices. Put it back in Catalog history so the next publish doesn't bring them back." : ""),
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
    if (r) onDone(r.notified ? `Approval requested. ${r.notified} ${r.notified === 1 ? "person was" : "people were"} emailed.` : "Approval requested.");
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Go back to this version">
        <h2>Go back to {dateTime(version.publishedAt)}</h2>
        {plan.error && <Notice kind="error">{plan.error}</Notice>}
        {!p ? (
          <Loading />
        ) : (
          <>
            <p className="muted">What guests will see change. Dishes keep today's sold-out state.</p>
            {p.changes.length ? <ChangeList changes={p.changes} needsApproval={p.needsApproval} max={12} /> : <p className="muted">Nothing guests would notice.</p>}
            <label className="check">
              <input type="checkbox" checked={restoreDraft} onChange={(e) => setRestoreDraft(e.target.checked)} />
              <span>
                Also put this branch's draft back (which dishes it sells and its prices)
                <small className="muted"> so the next publish doesn't bring the change back. The brand's catalog stays as it is.</small>
              </span>
            </label>
            {request?.status === "pending" && (
              <Notice kind="warning">
                Approval requested {dateTime(request.createdAt)}. Waiting for a decision. <Link to={`/approvals/${request.id}`}>View request</Link>
              </Notice>
            )}
            {request?.status === "approved" && <Notice kind="success">Approved. You can go back now.</Notice>}
            {ask && (
              <>
                <Notice kind="warning">Going back changes {p.needsApproval.map((c) => (CATEGORY_LABELS[c] ?? c).toLowerCase()).join(", ")}, which needs someone else's approval.</Notice>
                <label>
                  Note for the approver (optional)
                  <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: yesterday's prices were wrong" />
                </label>
              </>
            )}
          </>
        )}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          {p && (ask ? (
            <button className="primary" disabled={busy} onClick={() => void requestApproval()}>
              Ask for approval
            </button>
          ) : (
            <button className="primary" disabled={busy || request?.status === "pending"} onClick={() => void run(goBack)}>
              Go back now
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
  const branchNames = (ids: string[]) => ids.map((id) => branches.find((b) => b.id === id)?.nameEn ?? "A branch").join(", ");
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
          <h1>Catalog History</h1>
          <p className="muted">{brand?.nameEn}: each version of the dishes, prices and sections your branches have published.</p>
        </div>
      </div>
      {result && (
        <Notice kind="success">
          Catalog put back to {dateTime(versions.data?.find((v) => v.publicationId === result.restoredFrom)?.publishedAt)}: {result.dishesChanged.length} dish
          {result.dishesChanged.length === 1 ? "" : "es"} and {result.sectionsChanged.length} section{result.sectionsChanged.length === 1 ? "" : "s"} changed in the draft.
          {result.dishesAddedSince.length + result.sectionsAddedSince.length > 0 &&
            ` ${result.dishesAddedSince.length} dishes and ${result.sectionsAddedSince.length} sections added since then stay as they are.`}{" "}
          Guests see it after each branch publishes:{" "}
          {brandBranches.map((b, i) => (
            <span key={b.id}>
              {i > 0 && ", "}
              <Link to={`/branches/${b.id}/publish`}>{b.nameEn}</Link>
            </span>
          ))}
          .
        </Notice>
      )}
      {versions.error && <Notice kind="error">{versions.error}</Notice>}
      {!versions.data ? (
        <Loading />
      ) : versions.data.length === 0 ? (
        <p className="muted">No branch has published this brand yet.</p>
      ) : (
        <ol className="versions">
          {versions.data.map((v) => (
            <li key={v.publicationId} className="card version">
              <div className="version-head">
                <div>
                  <strong>{dateTime(v.publishedAt)}</strong>
                  {v.matchesDraft && <span className="pill ok">Same as the draft now</span>}
                  <div className="muted small">
                    {v.dishes} dishes in {v.sections} sections · published at {branchNames(v.branchIds)}
                  </div>
                </div>
                {mayRestore && !v.matchesDraft && (
                  <div className="row-end">
                    <button onClick={() => setRestoring(v)}>Put the catalog back to this</button>
                  </div>
                )}
              </div>
              <ul className="plain-changes">
                {v.changes.slice(0, 8).map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
                {v.changes.length > 8 && <li className="muted">and {v.changes.length - 8} more</li>}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {restoring && (
        <div className="dialog-backdrop" onClick={() => setRestoring(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Put the catalog back">
            <h2>Put the catalog back to {dateTime(restoring.publishedAt)}?</h2>
            <p>Dish names, descriptions, photos, prices and option prices, and each section's name, order and dishes go back to how they were then.</p>
            <ul className="muted">
              <li>Dishes and sections added since stay as they are.</li>
              <li>Only the draft changes. Guests see it after each branch publishes, with the usual approvals for price and catalog changes.</li>
            </ul>
            <Notice kind="error">{error}</Notice>
            <div className="row-end">
              <button className="ghost" onClick={() => setRestoring(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy} onClick={() => void restore(restoring)}>
                {busy ? "Putting it back…" : "Put it back"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
