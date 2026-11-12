import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, type ChangeCategory } from "../api";
import { countFor } from "../UnpublishedChanges";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { CATEGORY_LABELS, Loading, Notice, useAction, useLoad } from "../ui";
import { Dialog } from "./CatalogEditor";
import { nm, t, tn, trLine } from "../i18n";

type Blocked = { branchId: string; name: string; problems?: string[]; needsApproval?: ChangeCategory[] };
type PublishResults = { results: { branchId: string; unchanged?: boolean; selfApproved?: boolean; approvalRequestId?: string }[] };
type RequestResults = { results: { branchId: string; request: { id: string; status: string; notified?: number } | null; error?: string }[] };

const labels = (cats: ChangeCategory[]) => cats.map((c) => (CATEGORY_LABELS[c] ? t(CATEGORY_LABELS[c]) : c).toLowerCase()).join(t(", "));

/**
 * Publish several branches of a brand together, for example after a master price change. All or
 * nothing: if any chosen branch can't go out yet, none does, and each one's blocker is listed.
 */
export function PublishAll() {
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const { can } = useSession();
  const pending = useLoad(
    async () => Object.fromEntries(await Promise.all(brandBranches.map(async (b) => [b.id, await countFor(b.id, true)] as const))),
    [brandId, brandBranches.length],
  );
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [note, setNote] = useState("");
  const [blocked, setBlocked] = useState<Blocked[]>([]);
  const [result, setResult] = useState<string | null>(null);
  /** What happened to each branch in the last publish, listed under the result. */
  const [outcome, setOutcome] = useState<{ branchId: string; text: string }[]>([]);
  const [confirming, setConfirming] = useState(false);
  /** Staging only: the server offers a publish that fails on purpose, to check nothing stays half published. */
  const failureTest = useLoad(() => api<{ available: boolean }>("GET", "/publish/failure-test").catch(() => ({ available: false })), []);
  const [failOnPurpose, setFailOnPurpose] = useState(false);
  /** Branches whose drafts changed after the confirmation opened (another tab, another person). */
  const [stale, setStale] = useState<string[]>([]);
  const { busy, error, setError, run } = useAction();

  const data = pending.data;
  const withChanges = brandBranches.filter((b) => data?.[b.id]?.changes.length);
  // A branch whose draft was cleared or published elsewhere drops out: there is nothing left to publish.
  const selected = (chosen ?? withChanges.map((b) => b.id)).filter((id) => data?.[id]?.changes.length);
  const toggle = (id: string) => setChosen(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const nameOf = (id: string) => nm(brandBranches.find((b) => b.id === id)) || t("A branch");
  // Not branches this person approves just by publishing: asking someone else would only add a step.
  const askable = selected.filter((id) => data?.[id]?.needsApproval.length && !data[id]!.selfApproves && !data[id]!.approvalRequest && !data[id]!.problems?.length);

  // Coming back to the tab with the confirmation open (after editing in another tab) shows the drafts as they are now.
  useEffect(() => {
    if (!confirming) return;
    const back = () => document.hidden || void pending.reload();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [confirming, pending.reload]);

  const openConfirm = async () => {
    setStale([]);
    await pending.reload();
    setConfirming(true);
  };

  /** Publishes; answers true when the confirmation should stay open (it was out of date and now shows the current drafts). */
  const publish = async (): Promise<boolean> => {
    setResult(null);
    setBlocked([]);
    setOutcome([]);
    setError(null);
    try {
      // What the confirmation showed for each branch: the server publishes only if every draft is still exactly that.
      const expect = Object.fromEntries(selected.map((id) => [id, { changeHash: data?.[id]?.changeHash, livePublicationId: data?.[id]?.livePublicationId ?? null }]));
      const r = await api<PublishResults>("POST", `/brands/${brandId}/publish`, { branchIds: selected, expect, ...(failOnPurpose ? { failureTest: true } : {}) });
      const fresh = r.results.filter((x) => !x.unchanged);
      setOutcome(r.results.map((x) => ({ branchId: x.branchId, text: x.unchanged ? t("Nothing new: guests already see this menu") : t("Published") })));
      setResult(
        fresh.length
          ? fresh.some((x) => x.selfApproved)
            ? t("Published {branches}. Your approval was recorded in the activity log.", { branches: fresh.map((x) => nameOf(x.branchId)).join(t(", ")) })
            : t("Published {branches}.", { branches: fresh.map((x) => nameOf(x.branchId)).join(t(", ")) })
          : t("Nothing new to publish. Guests already see these menus."),
      );
      setChosen(null);
      await pending.reload();
      return false;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.body.changed)) {
        setStale((e.body.changed as { branchId: string }[]).map((x) => nameOf(x.branchId)));
        await pending.reload();
        return true;
      }
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.body.blocked)) {
        setBlocked(e.body.blocked as Blocked[]);
        setError(t("Nothing was published, so no branch was left half done. Sort out these branches or leave them out, then publish again."));
      } else if (e instanceof ApiError && e.status === 500 && e.body.failed) {
        // Publishing failed part way and the server put the branches back: said in the dashboard's language.
        const body = e.body as { failed: { branchId: string }; revertedIds?: string[]; stuck?: string[] };
        const branch = nameOf(body.failed.branchId);
        setError(
          body.stuck?.length
            ? t("Publishing {branch} failed, and {stuck} couldn't be put back to what guests saw before. Open each branch's Publishing History to check what guests see, then publish again.", { branch, stuck: body.stuck.join(t(", ")) })
            : body.revertedIds?.length
              ? t("Publishing {branch} failed, so nothing was published: {reverted} went back to what guests saw before. Drafts are kept. Try again; if it fails again, publish {branch} on its own to see why.", { branch, reverted: body.revertedIds.map(nameOf).join(t(", ")) })
              : t("Publishing {branch} failed, so nothing was published. Drafts are kept. Try again; if it fails again, publish {branch} on its own to see why.", { branch }),
        );
      } else setError(e instanceof Error ? e.message : String(e));
      // What guests see now, after the branches were put back.
      if (e instanceof ApiError && e.status === 500) await pending.reload();
      return false;
    } finally {
      setFailOnPurpose(false);
    }
  };

  const ask = async () => {
    const r = await run(() => api<RequestResults>("POST", `/brands/${brandId}/approval-requests`, { branchIds: askable, note }));
    if (r) {
      const made = r.results.filter((x) => x.request);
      const failed = r.results.filter((x) => x.error);
      const notified = made.reduce((a, x) => a + (x.request?.notified ?? 0), 0);
      setResult(
        (made.length ? t("Approval requested for {branches}.", { branches: made.map((x) => nameOf(x.branchId)).join(t(", ")) }) : t("No approval was requested.")) +
          (notified ? ` ${tn(notified, "{n} email sent.", "{n} emails sent.")}` : "") +
          (failed.length ? ` ${t("Not asked: {list}.", { list: failed.map((x) => `${nameOf(x.branchId)} (${x.error})`).join(t("; ")) })}` : ""),
      );
      setNote("");
      setBlocked([]);
      await pending.reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Multi-branch Publishing")}</h1>
          <p className="muted">{t("{brand}: put several branches' drafts live in one step. If any can't go out yet, none of them does.", { brand: nm(brand) })}</p>
        </div>
      </div>
      <Notice kind="success">
        {result && (
          <>
            {result}
            {outcome.length > 1 && (
              <ul className="problems">
                {outcome.map((o) => (
                  <li key={o.branchId}>
                    <strong>{nameOf(o.branchId)}:</strong> {o.text}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Notice>
      <Notice kind="error">{error || pending.error}</Notice>
      {blocked.length > 0 && (
        <Notice kind="warning">
          <ul className="problems">
            {blocked.map((b) => (
              <li key={b.branchId}>
                <strong>{b.name}:</strong> {b.problems?.length ? t("fix first: {problems}", { problems: b.problems.map(trLine).join(t("; ")) }) : t("needs approval for {categories}", { categories: labels(b.needsApproval ?? []) })}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {!data ? (
        <Loading />
      ) : (
        <>
          <table className="table card publish-all">
            <thead>
              <tr>
                <th />
                <th>{t("Branch")}</th>
                <th>{t("Waiting to go live")}</th>
                <th>{t("Approval")}</th>
              </tr>
            </thead>
            <tbody>
              {brandBranches.map((b) => {
                const p = data[b.id]!;
                const req = p.approvalRequest;
                return (
                  <tr key={b.id}>
                    <td>
                      <input type="checkbox" aria-label={t("Publish {branch}", { branch: nm(b) })} checked={selected.includes(b.id)} disabled={!p.changes.length} onChange={() => toggle(b.id)} />
                    </td>
                    <td>
                      <Link to={`/branches/${b.id}/publish`}>{nm(b)}</Link>
                    </td>
                    <td>
                      {p.changes.length ? tn(p.changes.length, "{n} change: {categories}", "{n} changes: {categories}", { categories: labels(p.categories) }) : <span className="muted">{t("Nothing to publish: the published menu matches the draft")}</span>}
                      {p.problems?.length ? <div className="error small">{t("Fix first: {problems}", { problems: p.problems.map(trLine).join(t("; ")) })}</div> : null}
                    </td>
                    <td>
                      {!p.needsApproval.length ? (
                        <span className="muted">{t("Not needed")}</span>
                      ) : req?.status === "approved" ? (
                        <span className="pill ok">{t("Approved")}</span>
                      ) : p.selfApproves ? (
                        <span className="pill ok">{t("Needs approval: yours counts")}</span>
                      ) : req?.status === "pending" ? (
                        <Link to={`/approvals/${req.id}`}>
                          <span className="pill warn">{t("Waiting")}</span>
                        </Link>
                      ) : (
                        <span className="pill warn">{t("Needs approval")}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {askable.length > 0 && (
            <section className="card stack">
              <h2>{t("Ask for approval")}</h2>
              <p className="muted">
                {tn(
                  askable.length,
                  "{branches} has changes that need someone else's approval. One request per branch is sent to the people who can approve it.",
                  "{branches} have changes that need someone else's approval. One request per branch is sent to the people who can approve it.",
                  { branches: askable.map(nameOf).join(t(", ")) },
                )}
              </p>
              <label>
                {t("Note for the approvers (optional)")}
                <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("For example: new prices across all branches from Monday")} />
              </label>
              <div className="row-end">
                <button disabled={busy} onClick={() => void ask()}>
                  {tn(askable.length, "Ask for approval for {n} branch", "Ask for approval for {n} branches")}
                </button>
              </div>
            </section>
          )}
          {can("publish") && (
            <div className="row-end">
              <button className="primary" disabled={busy || !selected.length} onClick={() => void openConfirm()}>
                {tn(selected.length, "Publish {n} branch…", "Publish {n} branches…")}
              </button>
            </div>
          )}
          {confirming && (
            <Dialog
              title={tn(selected.length, "Publish {n} branch?", "Publish {n} branches?")}
              submitLabel={t("Publish now")}
              busy={busy}
              error={null}
              onClose={() => busy || setConfirming(false)}
              onSubmit={() => {
                if (!selected.length) return setConfirming(false);
                // The dialog stays open while the branches publish, so it's clear the work is going on.
                void run(publish).then((again) => again || setConfirming(false));
              }}
            >
              {stale.length > 0 && (
                <Notice kind="warning">
                  {selected.length
                    ? t("{branches} changed since you opened this, so nothing was published. Check the changes below, then publish again.", { branches: stale.join(t(", ")) })
                    : t("{branches} changed since you opened this, so nothing was published. Nothing is waiting to go live any more.", { branches: stale.join(t(", ")) })}
                </Notice>
              )}
              <ul className="confirm-list">
                {selected.map((id) => {
                  const c = data?.[id];
                  const n = c?.changes.length ?? 0;
                  return (
                    <li key={id}>
                      <strong>{nameOf(id)}</strong>
                      <span className="muted">
                        {n ? tn(n, "{n} change: {categories}", "{n} changes: {categories}", { categories: labels(c!.categories) }) : t("Nothing new")}
                      </span>
                      {busy && <span className="pill">{t("Publishing…")}</span>}
                    </li>
                  );
                })}
              </ul>
              {failureTest.data?.available && selected.length > 1 && (
                <label className="check">
                  <input type="checkbox" checked={failOnPurpose} disabled={busy} onChange={(e) => setFailOnPurpose(e.target.checked)} />
                  {t("Staging test: make the last branch fail after it goes live, to check that every branch goes back to what guests saw before")}
                </label>
              )}
              <p className="muted small" role="status">
                {busy
                  ? tn(selected.length, "Publishing {n} branch. Keep this page open; it can take up to a minute.", "Publishing {n} branches together. Keep this page open; it can take up to a minute.")
                  : t("Guests see the new menus as soon as this finishes. If any branch can't go out yet, none of them does.")}
              </p>
            </Dialog>
          )}
        </>
      )}
    </>
  );
}
