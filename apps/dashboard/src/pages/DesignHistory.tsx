import { get, type DesignDraft } from "../api";
import { useConfirm } from "../Confirm";
import { locale, t, tn, trLine } from "../i18n";
import { Loading, Notice, useLoad } from "../ui";

export interface DesignVersion {
  version: number;
  publishedAt: string;
  publishedBy: string | null;
  branches: number;
  changes: string[];
  design: DesignDraft;
}

/**
 * Design history (Publish tab): every published version, newest first, with who published it and
 * what it changed. Preview shows a version in the preview without applying anything; Restore as
 * draft makes it the draft (undo still works), and guests keep the live design until it is published.
 */
export function DesignHistory(props: { brandId: string; liveVersion: number | null; reloadKey: unknown; peeking: number | null; onPreview: (v: DesignVersion | null) => void; onRestore: (v: DesignVersion) => void; mayEdit: boolean }) {
  const ask = useConfirm();
  const list = useLoad(() => get<{ versions: DesignVersion[] }>(`/brands/${props.brandId}/design/versions`), [props.brandId, props.reloadKey]);
  const when = (iso: string) => new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="card">
      <h2>{t("Design history")}</h2>
      <p className="muted small">{t("Every published design is kept as a version. Restoring one makes it your draft; guests keep the live design until you publish.")}</p>
      {list.error ? (
        <Notice kind="error">{list.error}</Notice>
      ) : !list.data ? (
        <Loading />
      ) : !list.data.versions.length ? (
        <p className="muted">{t("No design has been published yet.")}</p>
      ) : (
        <ol className="design-history">
          {list.data.versions.map((v) => (
            <li key={v.version} className={props.peeking === v.version ? "on" : ""}>
              <div className="dh-head">
                <strong>v{v.version}</strong>
                {v.version === props.liveVersion && <span className="state ok">{t("Live")}</span>}
                <span className="muted small">
                  {[v.publishedBy, when(v.publishedAt), tn(v.branches, "{n} branch", "{n} branches")].filter(Boolean).join(" · ")}
                </span>
              </div>
              {v.changes.length > 0 && (
                <ul className="dh-changes small">
                  {v.changes.slice(0, 4).map((c) => (
                    <li key={c}>{trLine(c)}</li>
                  ))}
                  {v.changes.length > 4 && <li className="muted">{tn(v.changes.length - 4, "and {n} more change", "and {n} more changes")}</li>}
                </ul>
              )}
              <div className="dh-actions">
                <button className="ghost" aria-pressed={props.peeking === v.version} onClick={() => props.onPreview(props.peeking === v.version ? null : v)}>
                  {props.peeking === v.version ? t("Stop preview") : t("Preview")}
                </button>
                {props.mayEdit && (
                  <button
                    className="ghost"
                    onClick={async () => {
                      const ok = await ask({
                        title: t("Restore v{version} as the draft?", { version: v.version }),
                        body: t("Your draft becomes design v{version}. Guests keep seeing the live design until you publish. You can undo this.", { version: v.version }),
                        confirmLabel: t("Restore as draft"),
                      });
                      if (ok) props.onRestore(v);
                    }}
                  >
                    {t("Restore as draft")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
