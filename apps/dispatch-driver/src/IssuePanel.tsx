import { useState } from "react";
import { api, type DriverIssue, type OrderIssue, type RunTask, type Stop } from "./api";
import type { Phrase } from "./i18n";

/*
 * Report a problem (Driver App PRD sections 48 to 57): fixed reasons for the stop the driver is
 * at, one optional line of text, and dispatch decides what happens next. Safety comes first: an
 * accident report tells the driver to get help before anything else (section 116).
 */

type T = (key: Phrase, vars?: Record<string, string>) => string;
type Choice = { issue: OrderIssue | DriverIssue; task?: RunTask; label: string };

const ORDER_REASONS: Record<"pickup" | "dropoff", OrderIssue[]> = {
  pickup: ["not_ready", "order_damaged"],
  dropoff: ["customer_unreachable", "wrong_location", "payment_problem", "order_damaged"],
};

export function IssuePanel({ t, stop, onClose }: { t: T; stop: Stop; onClose: () => void }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Choice | null>(null);
  const [error, setError] = useState<Phrase | null>(null);

  const tasks = stop.kind === "pickup" ? (stop.tasks ?? []).filter((x) => x.state === "assigned" || x.state === "at_pickup") : [stop.task!];
  const choices: Choice[] = [
    ...ORDER_REASONS[stop.kind].flatMap((issue) => tasks.map((task) => ({ issue, task, label: t(`issue_${issue}`) + (tasks.length > 1 ? ` · #${task.orderRef}` : "") }))),
    { issue: "vehicle_problem", label: t("issue_vehicle_problem") },
    { issue: "accident", label: t("issue_accident") },
  ];

  const send = async () => {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      await api.reportIssue(choice.issue, choice.task?.id, note.trim() || undefined);
      setSent(choice);
    } catch (err) {
      setError((err as { status?: number }).status === 0 ? "offline" : "failed");
    } finally {
      setBusy(false);
    }
  };

  if (sent)
    return (
      <section className="card issue" role="status">
        {sent.issue === "accident" && <p className="safety">{t("safetyFirst")}</p>}
        <h2>{t("issueSent")}</h2>
        <p className="muted">{t(sent.issue === "accident" || sent.issue === "vehicle_problem" ? "issueSentDriver" : "issueSentOrder")}</p>
        <button className="primary big" onClick={onClose}>
          {t("ok")}
        </button>
      </section>
    );

  return (
    <section className="card issue">
      <h2>{t("reportProblem")}</h2>
      <fieldset>
        {choices.map((c) => (
          <label key={c.issue + (c.task?.id ?? "")} className={`choice ${c.issue === "accident" ? "urgent" : ""}`}>
            <input type="radio" name="issue" checked={choice?.issue === c.issue && choice.task?.id === c.task?.id} onChange={() => setChoice(c)} />
            {c.label}
          </label>
        ))}
      </fieldset>
      {choice?.issue === "accident" && <p className="safety">{t("safetyFirst")}</p>}
      <label>
        {t("issueNote")}
        <input type="text" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <p className="error">{t(error)}</p>}
      <button className="danger big" disabled={!choice || busy} onClick={send}>
        {t("sendReport")}
      </button>
      <button className="secondary" disabled={busy} onClick={onClose}>
        {t("cancel")}
      </button>
    </section>
  );
}
