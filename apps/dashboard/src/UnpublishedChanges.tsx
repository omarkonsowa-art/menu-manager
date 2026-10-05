import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { ApiError, SAVED_EVENT, api, get, type Branch, type Change, type PendingChanges } from "./api";
import { useSession } from "./session";
import { Popover } from "./ui";

/** Reloads on navigation and after every save, quietly; a failed count just hides the pill. */
export function usePending(branchIds: string[]) {
  const location = useLocation();
  const [data, setData] = useState<Map<string, PendingChanges> | null>(null);
  const [tick, setTick] = useState(0);
  const key = branchIds.join();
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    window.addEventListener(SAVED_EVENT, bump);
    window.addEventListener("focus", bump);
    return () => {
      window.removeEventListener(SAVED_EVENT, bump);
      window.removeEventListener("focus", bump);
    };
  }, []);
  useEffect(() => {
    let live = true;
    if (!branchIds.length) return setData(null);
    // Saves often come in bursts (bulk edits); wait for a quiet moment before counting.
    const t = setTimeout(() => {
      Promise.all(branchIds.map((id) => get<PendingChanges>(`/branches/${id}/changes`)))
        .then((all) => live && setData(new Map(branchIds.map((id, i) => [id, all[i]!]))))
        .catch(() => live && setData(null));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, tick, location.pathname]);
  return { data, refresh: () => setTick((t) => t + 1) };
}

/** Items with changes guests don't see yet, in any of these branches. */
export function usePendingItems(branchIds: string[]) {
  const { data } = usePending(branchIds);
  return useMemo(() => new Set([...(data?.values() ?? [])].flatMap((c) => c.changes.map((x) => x.productId).filter((id): id is string => !!id))), [data]);
}

const PendingItems = createContext<Set<string>>(new Set());
export const PendingItemsProvider = PendingItems.Provider;

/** A quiet "Unpublished" tag on a row whose item has changes waiting to be published. */
export function UnpublishedTag({ productId }: { productId: string }) {
  const pending = useContext(PendingItems);
  if (!pending.has(productId)) return null;
  return (
    <span className="unpub-tag" title="Changed since the live menu. Guests see it after the branch publishes.">
      <span aria-hidden>○</span> Unpublished
    </span>
  );
}

/** Changes grouped by item, using the "Item name: what changed" shape the server writes. */
function byItem(changes: Change[]) {
  const groups = new Map<string, { name: string; lines: string[] }>();
  for (const c of changes) {
    const at = c.text.search(/[:,]/);
    const name = at > 0 ? c.text.slice(0, at) : c.text;
    const rest = at > 0 ? c.text.slice(at + 1).trim() : "";
    const k = c.productId ?? `other:${name}`;
    const g = groups.get(k) ?? { name, lines: [] };
    if (rest) g.lines.push(rest);
    groups.set(k, g);
  }
  return [...groups.values()];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The draft state, always in view: "7 unpublished changes" in the top bar. In a branch it opens a
 * summary of what changed, item by item, with Preview, Publish now and Schedule. On brand pages it
 * lists the branches with something waiting, since master edits reach guests branch by branch.
 */
export function UnpublishedChanges({ scope, brandId, branch, brandBranches }: { scope: "master" | "branch" | "org"; brandId?: string; branch?: Branch; brandBranches: Branch[] }) {
  const ids = scope === "branch" && branch ? [branch.id] : scope === "master" ? brandBranches.map((b) => b.id) : [];
  const { data, refresh } = usePending(ids);
  if (!data) return null;

  if (scope === "branch" && branch) {
    const c = data.get(branch.id);
    if (!c || c.changes.length === 0) return <span className="draft-pill clean">All changes published</span>;
    return (
      <Popover label={<><span className="draft-dot" aria-hidden />{plural(c.changes.length, "unpublished change")}</>} className="draft-pill" title={`${plural(c.changes.length, "unpublished change")} at ${branch.nameEn}. Review`} panelClass="draft-panel" align="end">
        {(close) => <BranchSummary branch={branch} pending={c} close={close} refresh={refresh} />}
      </Popover>
    );
  }

  const waiting = brandBranches.filter((b) => (data.get(b.id)?.changes.length ?? 0) > 0);
  if (!waiting.length) return <span className="draft-pill clean">All branches published</span>;
  return (
    <Popover label={<><span className="draft-dot" aria-hidden />{plural(waiting.length, "branch", "branches")} with unpublished changes</>} className="draft-pill" title="Branches with unpublished changes" panelClass="draft-panel" align="end">
      {(close) => (
        <div>
          <p className="eyebrow">Waiting to publish</p>
          <p className="muted small">Master Catalog edits reach guests when each branch publishes.</p>
          <ul className="draft-branches">
            {waiting.map((b) => (
              <li key={b.id}>
                <Link to={`/branches/${b.id}/publish`} onClick={close}>
                  {b.nameEn}
                </Link>
                <span className="muted">{plural(data.get(b.id)!.changes.length, "change")}</span>
              </li>
            ))}
          </ul>
          <div className="draft-actions">
            <Link className="button primary" to={`/brands/${brandId}/publish`} onClick={close}>
              Publish several branches…
            </Link>
          </div>
        </div>
      )}
    </Popover>
  );
}

function BranchSummary({ branch, pending, close, refresh }: { branch: Branch; pending: PendingChanges; close: () => void; refresh: () => void }) {
  const { can } = useSession();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const items = byItem(pending.changes);
  const problems = pending.problems ?? [];
  const blocked = problems.length > 0;

  const publish = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ unchanged?: boolean }>("POST", `/branches/${branch.id}/publish`);
      setNote({ kind: "success", text: r.unchanged ? "Nothing new to publish." : "Published. Guests see the new menu now." });
      refresh();
    } catch (e) {
      // Problems and approvals are explained in full on the Preview & Publish page.
      setNote({ kind: "error", text: e instanceof ApiError && e.status === 409 ? "This can't be published from here yet. Open Preview & Publish to see why." : e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="eyebrow">Unpublished at {branch.nameEn}</p>
      <p className="muted small">
        {plural(items.length, "item")} changed since the live menu. Guests see none of this until it's published.
      </p>
      <ul className="draft-list">
        {items.slice(0, 12).map((g, i) => (
          <li key={i}>
            <strong>{g.name}</strong>
            {g.lines.length > 0 && <span className="muted"> {g.lines.join(" · ")}</span>}
          </li>
        ))}
        {items.length > 12 && <li className="muted">and {items.length - 12} more on Preview &amp; Publish</li>}
      </ul>
      {problems.length > 0 && <p className="draft-note error">{plural(problems.length, "problem")} to fix before publishing.</p>}
      {pending.needsApproval.length > 0 && <p className="draft-note">Some changes need approval.</p>}
      {note && <p className={`draft-note ${note.kind}`}>{note.text}</p>}
      <div className="draft-actions">
        <Link className="button" to={`/branches/${branch.id}/publish`} onClick={close}>
          Preview changes
        </Link>
        {can("publish") && (
          <>
            <Link className="button ghost" to={`/branches/${branch.id}/publish#schedule`} onClick={close}>
              Schedule…
            </Link>
            <button className="primary" disabled={busy || blocked} onClick={() => void publish()}>
              {busy ? "Publishing…" : "Publish now"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
