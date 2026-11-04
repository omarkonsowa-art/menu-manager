import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { APPROVAL_LINE, approvalState } from "./approvalState";
import { Link } from "react-router";
import { ApiError, SAVED_EVENT, api, editCount, get, type Branch, type Change, type PendingChanges, type SavedDetail } from "./api";
import { useSession } from "./session";
import { Popover } from "./ui";
import { nm, t, tn, tr, trLine } from "./i18n";

/**
 * Saves that can't change what a branch would publish: the design draft (only Publish design
 * reaches guests), the inbox and the admin's own account. Counting again after these would make
 * the API rebuild every branch's whole menu for nothing.
 */
const NOT_MENU = [/^\/brands\/[^/]+\/design$/, /^\/notifications(\/|$)/, /^\/auth\//];
const changesMenu = (e: Event) => {
  const d = (e as CustomEvent<SavedDetail | undefined>).detail;
  return !d || !NOT_MENU.some((re) => re.test(d.path));
};

/** Counts are kept this long when the tab comes back into view; edits made here refresh at once. */
const FRESH_MS = 60_000;

/**
 * One count per branch, shared by everything on the page (the top-bar pill and the "Unpublished"
 * tags on the Catalog and Branch menu pages), so a page asks the API once per branch, not once per
 * part. Each count makes the API compare the branch's whole draft with the live menu, which is
 * slow work, so it's asked again only after a menu save or when an old count comes back into view.
 */
const cache = new Map<string, { at: number; value: Promise<PendingChanges> }>();
/** Told when a branch gets a new count, so every part showing it (the top-bar pill too) shows that one. */
const counted = new Set<(id: string, value: PendingChanges) => void>();
/**
 * The branch's count, from the shared cache while it's fresh. `fresh` asks the API again anyway:
 * the publishing pages do, and their answer replaces what the top bar shows, so the two never differ.
 */
export const countFor = (id: string, fresh = false) => {
  const hit = cache.get(id);
  if (!fresh && hit && Date.now() - hit.at < FRESH_MS) return hit.value;
  const value = get<PendingChanges>(`/branches/${id}/changes`);
  cache.set(id, { at: Date.now(), value });
  value.then(
    (v) => cache.get(id)?.value === value && counted.forEach((f) => f(id, v)),
    // A failed count isn't kept: the next look tries again.
    () => cache.get(id)?.value === value && cache.delete(id),
  );
  return value;
};

/** Counts for these branches; quietly reloads after menu saves. A failed count just hides the pill. */
export function usePending(branchIds: string[]) {
  const [data, setData] = useState<Map<string, PendingChanges> | null>(null);
  const [tick, setTick] = useState(0);
  const key = branchIds.join();
  useEffect(() => {
    // Every part listening clears before any of them asks again (that waits a moment), so they share one count.
    const saved = (e: Event) => changesMenu(e) && (cache.clear(), setTick((t) => t + 1));
    const back = () => document.hidden || setTick((t) => t + 1);
    // A newer count of one of these branches, asked by another part of the page.
    const update = (id: string, v: PendingChanges) => setData((d) => (d?.has(id) ? new Map(d).set(id, v) : d));
    window.addEventListener(SAVED_EVENT, saved);
    document.addEventListener("visibilitychange", back);
    counted.add(update);
    return () => {
      window.removeEventListener(SAVED_EVENT, saved);
      document.removeEventListener("visibilitychange", back);
      counted.delete(update);
    };
  }, []);
  useEffect(() => {
    let live = true;
    if (!branchIds.length) return setData(null);
    // Saves often come in bursts (bulk edits); wait for a quiet moment before counting.
    const t = setTimeout(
      () => {
        Promise.all(branchIds.map((id) => countFor(id)))
          .then((all) => live && setData(new Map(branchIds.map((id, i) => [id, all[i]!]))))
          .catch(() => live && setData(null));
      },
      tick ? 800 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, tick]);
  return {
    data,
    /** Ask again if the counts are older than FRESH_MS (opening the pop-up does). */
    recheck: () => setTick((t) => t + 1),
    refresh: () => {
      cache.clear();
      setTick((t) => t + 1);
    },
  };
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
    <span className="unpub-tag" title={t("Changed since the live menu. Guests see it after the branch publishes.")}>
      <span aria-hidden>○</span> {t("Unpublished")}
    </span>
  );
}

/** Runs `run` once when it appears: a pop-up checks its counts are still current when opened. */
function OnOpen({ run, children }: { run: () => void; children: ReactNode }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(run, []);
  return <div>{children}</div>;
}

/** Changes grouped by item, using the "Item name: what changed" shape the server writes. */
function byItem(changes: Change[]) {
  const groups = new Map<string, { name: string; lines: string[] }>();
  for (const c of changes) {
    // A line about the whole branch ("Colors changed") is its own entry.
    if (!c.productId) {
      groups.set(`other:${c.text}`, { name: trLine(c.text), lines: [] });
      continue;
    }
    const at = c.text.search(/[:,]/);
    const name = at > 0 ? c.text.slice(0, at) : c.text;
    const rest = at > 0 ? c.text.slice(at + 1).trim() : "";
    const k = c.productId;
    const g = groups.get(k) ?? { name, lines: [] };
    if (rest) g.lines.push(trLine(rest));
    groups.set(k, g);
  }
  return [...groups.values()];
}


/**
 * The draft state, always in view: "7 unpublished changes" in the top bar. In a branch it opens a
 * summary of what changed, item by item, with Preview, Publish now and Schedule. On brand pages it
 * lists the branches with something waiting, since master edits reach guests branch by branch.
 */
export function UnpublishedChanges({ scope, brandId, branch, brandBranches }: { scope: "master" | "branch" | "org"; brandId?: string; branch?: Branch; brandBranches: Branch[] }) {
  const ids = scope === "branch" && branch ? [branch.id] : scope === "master" ? brandBranches.map((b) => b.id) : [];
  const { data, refresh, recheck } = usePending(ids);
  if (!data) return null;

  if (scope === "branch" && branch) {
    const c = data.get(branch.id);
    if (!c || c.changes.length === 0) return <span className="draft-pill clean">{t("All changes published")}</span>;
    return (
      <Popover label={<><span className="draft-dot" aria-hidden />{tn(editCount(c.changes), "{n} unpublished change", "{n} unpublished changes")}</>} className="draft-pill" title={tn(editCount(c.changes), "{n} unpublished change at {branch}. Review", "{n} unpublished changes at {branch}. Review", { branch: nm(branch) })} panelClass="draft-panel" align="end">
        {(close) => (
          <OnOpen run={recheck}>
            <BranchSummary branch={branch} pending={c} close={close} refresh={refresh} />
          </OnOpen>
        )}
      </Popover>
    );
  }

  const waiting = brandBranches.filter((b) => (data.get(b.id)?.changes.length ?? 0) > 0);
  if (!waiting.length) return <span className="draft-pill clean">{t("All branches published")}</span>;
  return (
    <Popover label={<><span className="draft-dot" aria-hidden />{tn(waiting.length, "{n} branch with unpublished changes", "{n} branches with unpublished changes")}</>} className="draft-pill" title={t("Branches with unpublished changes")} panelClass="draft-panel" align="end">
      {(close) => (
        <OnOpen run={recheck}>
          <p className="eyebrow">{t("Waiting to publish")}</p>
          <p className="muted small">{t("Master Catalog edits reach guests when each branch publishes.")}</p>
          <ul className="draft-branches">
            {waiting.map((b) => (
              <li key={b.id}>
                <Link to={`/branches/${b.id}/publish`} onClick={close}>
                  {nm(b)}
                </Link>
                <span className="muted">{tn(editCount(data.get(b.id)!.changes), "{n} change", "{n} changes")}</span>
              </li>
            ))}
          </ul>
          <div className="draft-actions">
            <Link className="button primary" to={`/brands/${brandId}/publish`} onClick={close}>
              {t("Publish several branches…")}
            </Link>
          </div>
        </OnOpen>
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
  const approval = approvalState(pending);

  const publish = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ unchanged?: boolean }>("POST", `/branches/${branch.id}/publish`);
      setNote({ kind: "success", text: r.unchanged ? t("Nothing new to publish.") : t("Published. New visits see it now, and menus already open on phones update within about a minute.") });
      refresh();
    } catch (e) {
      // Problems and approvals are explained in full on the Preview & Publish page.
      setNote({ kind: "error", text: e instanceof ApiError && e.status === 409 ? t("This can't be published from here yet. Open Preview & Publish to see why.") : tr(e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="eyebrow">{t("Unpublished at {branch}", { branch: nm(branch) })}</p>
      <p className="muted small">
        {tn(items.length, "{n} item changed since the live menu. Guests see none of this until it's published.", "{n} items changed since the live menu. Guests see none of this until it's published.")}
      </p>
      <ul className="draft-list">
        {items.slice(0, 12).map((g, i) => (
          <li key={i}>
            <strong>{g.name}</strong>
            {g.lines.length > 0 && <span className="muted"> {g.lines.join(" · ")}</span>}
          </li>
        ))}
        {items.length > 12 && <li className="muted">{t("and {n} more on Preview & Publish", { n: items.length - 12 })}</li>}
      </ul>
      {problems.length > 0 && <p className="draft-note error">{tn(problems.length, "{n} problem to fix before publishing.", "{n} problems to fix before publishing.")}</p>}
      {approval !== "none" && <p className={`draft-note${approval === "approved" ? " success" : ""}`}>{t(APPROVAL_LINE[approval])}</p>}
      {note && <p className={`draft-note ${note.kind}`}>{note.text}</p>}
      <div className="draft-actions">
        <Link className="button" to={`/branches/${branch.id}/publish`} onClick={close}>
          {t("Preview changes")}
        </Link>
        {can("publish") && (
          <>
            <Link className="button ghost" to={`/branches/${branch.id}/publish#schedule`} onClick={close}>
              {t("Schedule…")}
            </Link>
            <button className="primary" disabled={busy || blocked} onClick={() => void publish()}>
              {busy ? t("Publishing…") : t("Publish now")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
