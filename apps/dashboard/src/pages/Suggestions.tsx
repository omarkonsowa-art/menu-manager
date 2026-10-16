import { useState, type FormEvent } from "react";
import { api, get, type Importance, type PlatformSuggestion, type Suggestion } from "../api";
import { t } from "../i18n";
import { Loading, Notice, dateTime, useAction, useLoad } from "../ui";

const IMPORTANCE: { value: Importance; label: () => string; hint: () => string }[] = [
  { value: "low", label: () => t("Low"), hint: () => t("Nice to have, whenever there's time.") },
  { value: "medium", label: () => t("Medium"), hint: () => t("Would make everyday work easier.") },
  { value: "high", label: () => t("High"), hint: () => t("Slows the team down often.") },
  { value: "urgent", label: () => t("Urgent"), hint: () => t("Blocks work or service right now.") },
];
const label = (v: Importance) => IMPORTANCE.find((i) => i.value === v)!.label();

/** A small coloured tag for how important a suggestion is. */
function ImportancePill({ value }: { value: Importance }) {
  return <span className={`pill importance-${value}`}>{label(value)}</span>;
}

/** Your account: a button that opens a short form to suggest a feature, and what you've sent so far. */
export function SuggestFeature() {
  const mine = useLoad(() => get<Suggestion[]>("/suggestions/mine"), []);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [importance, setImportance] = useState<Importance | null>(null);
  const [sent, setSent] = useState(false);
  const { busy, error, setError, run } = useAction();

  const close = () => {
    setOpen(false);
    setTitle("");
    setDetails("");
    setImportance(null);
    setError(null);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!importance) return setError(t("Choose how important it is"));
    if (await run(() => api("POST", "/suggestions", { title, details, importance }))) {
      close();
      setSent(true);
      await mine.reload();
    }
  };

  return (
    <section className="card narrow-form suggest-card">
      <h2>{t("Suggest a feature")}</h2>
      <p className="muted">{t("Missing something, or found a step that could be easier? Tell us and say how much it matters to you.")}</p>
      {sent && !open && <Notice kind="success">{t("Thanks, your suggestion was sent.")}</Notice>}
      {open ? (
        <form className="stack" onSubmit={submit}>
          <label>
            {t("What would you like?")}
            <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} required placeholder={t("For example: copy a dish to another brand")} />
          </label>
          <label>
            {t("Details (optional)")}
            <textarea rows={4} maxLength={4000} value={details} onChange={(e) => setDetails(e.target.value)} placeholder={t("What are you trying to do, and what gets in the way today?")} />
          </label>
          <div className="stack-tight">
            <span id="importance-label">{t("How important is it?")}</span>
            <div className="segmented importance-pick" role="radiogroup" aria-labelledby="importance-label">
              {IMPORTANCE.map((i) => (
                <button key={i.value} type="button" role="radio" aria-checked={importance === i.value} className={importance === i.value ? "on" : ""} onClick={() => setImportance(i.value)}>
                  {i.label()}
                </button>
              ))}
            </div>
            <span className="small muted">{importance ? IMPORTANCE.find((i) => i.value === importance)!.hint() : t("Pick one.")}</span>
          </div>
          <Notice kind="error">{error}</Notice>
          <div className="row-end">
            <button type="button" className="ghost" onClick={close}>
              {t("Cancel")}
            </button>
            <button className="primary" disabled={busy}>
              {t("Send suggestion")}
            </button>
          </div>
        </form>
      ) : (
        <div className="row-end">
          <button
            className="primary"
            onClick={() => {
              setSent(false);
              setOpen(true);
            }}
          >
            {t("Suggest a feature")}
          </button>
        </div>
      )}
      {mine.data && mine.data.length > 0 && (
        <div className="stack-tight">
          <h3 className="small muted">{t("What you've sent")}</h3>
          <ul className="suggestion-list">
            {mine.data.map((s) => (
              <li key={s.id}>
                <span className="suggestion-title">{s.title}</span>
                <ImportancePill value={s.importance} />
                <span className="block small muted">{dateTime(s.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Platform console, super admin: every suggestion, most important first, then newest. */
export function PlatformSuggestions() {
  const { data, error } = useLoad(() => get<PlatformSuggestion[]>("/platform/suggestions"), []);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Feature suggestions")}</h1>
          <p className="muted">{t("Sent from Your account by restaurant teams and admins. Most important first, then newest. Each new one is also emailed to super admins.")}</p>
        </div>
      </div>
      <Notice kind="error">{error}</Notice>
      {!data ? (
        !error && <Loading />
      ) : data.length === 0 ? (
        <p className="muted">{t("No suggestions yet.")}</p>
      ) : (
        <ul className="suggestion-cards">
          {data.map((s) => (
            <li key={s.id} className="card">
              <div className="suggestion-head">
                <strong className="suggestion-title">{s.title}</strong>
                <ImportancePill value={s.importance} />
              </div>
              {s.details && <p className="suggestion-details">{s.details}</p>}
              <p className="small muted">
                {t("{name} ({email}) · {org} · {date}", {
                  name: s.senderName || s.senderEmail,
                  email: s.senderEmail,
                  org: s.organizationName ?? t("Platform"),
                  date: dateTime(s.createdAt),
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
