import { api, get, type DesignState } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { nm, t, tn, trLine } from "../i18n";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { cairoTime } from "./Publish";

export interface DesignSchedule {
  id: string;
  name: string;
  branchIds: string[];
  startAt: string;
  endAt: string | null;
  status: "scheduled" | "starting" | "live" | "ending" | "done" | "failed" | "cancelled";
  version: number | null;
  reason: string;
}

const STATUS: Record<DesignSchedule["status"], { label: string; tone: string }> = {
  scheduled: { label: "Scheduled", tone: "" },
  starting: { label: "Going live", tone: "" },
  live: { label: "Live now", tone: "ok" },
  ending: { label: "Ending", tone: "" },
  done: { label: "Finished", tone: "" },
  failed: { label: "Didn't go live", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "" },
};

/**
 * Scheduled designs (Publish tab): what is coming, what is live for a while, and what became of
 * the rest. One not yet started can be cancelled; a live one can be ended now, which takes its
 * branches back to the design they had before.
 */
export function DesignSchedules({ brandId, reloadKey, branches }: { brandId: string; reloadKey: unknown; branches: DesignState["branches"] }) {
  const ask = useConfirm();
  const { can } = useSession();
  const org = useOrg();
  const list = useLoad(() => get<{ schedules: DesignSchedule[] }>(`/brands/${brandId}/design/schedules`), [brandId, reloadKey]);
  const { busy, error, run } = useAction();
  const branchName = (id: string) => {
    const b = branches.find((x) => x.branchId === id);
    return (b && nm({ nameEn: b.name.en, nameAr: b.name.ar })) || nm(org.branches.find((x) => x.id === id)) || id;
  };
  const stop = async (s: DesignSchedule) => {
    const live = s.status === "live";
    const ok = await ask({
      title: live ? t("End this design now?") : t("Cancel this scheduled design?"),
      body: live ? t("Its branches go back to the design they had before. A branch that got another design since keeps it.") : t("Nothing changes for guests."),
      confirmLabel: live ? t("End now") : t("Cancel schedule"),
      danger: !live,
    });
    if (ok && (await run(() => api("POST", `/brands/${brandId}/design/schedules/${s.id}/cancel`)))) list.reload();
  };
  if (list.data && !list.data.schedules.length) return null;
  return (
    <section className="card">
      <h2>{t("Scheduled designs")}</h2>
      <p className="muted small">{t("Times are Cairo time. Permissions and the design are checked again just before each goes live.")}</p>
      <Notice kind="error">{list.error ?? error}</Notice>
      {!list.data ? (
        <Loading />
      ) : (
        <ol className="design-history">
          {list.data.schedules.map((s) => (
            <li key={s.id}>
              <div className="dh-head">
                <strong>{s.name || t("Scheduled design")}</strong>
                <span className={`state ${STATUS[s.status].tone}`}>{t(STATUS[s.status].label)}</span>
                {s.version && <span className="muted small">v{s.version}</span>}
              </div>
              <span className="small">
                {s.endAt ? t("{start} until {end}", { start: cairoTime(s.startAt), end: cairoTime(s.endAt) }) : t("From {start}, no end", { start: cairoTime(s.startAt) })}
              </span>
              <span className="muted small">
                {tn(s.branchIds.length, "{n} branch", "{n} branches")}: {s.branchIds.map(branchName).join(t(", "))}
              </span>
              {s.reason && <span className="muted small">{trLine(s.reason)}</span>}
              {can("publish") && (s.status === "scheduled" || s.status === "live") && (
                <div className="dh-actions">
                  <button className="ghost" disabled={busy} onClick={() => void stop(s)}>
                    {s.status === "live" ? t("End now") : t("Cancel schedule")}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
