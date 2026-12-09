import { useState } from "react";
import { api, ApiError, type Run, type RunTask, type Stop, type TaskStep } from "./api";
import { enqueue, flush, opId } from "./queue";
import type { Lang, Phrase } from "./i18n";
import { IssuePanel } from "./IssuePanel";

/*
 * The current run (Driver App PRD sections 16 to 42 and 84): the next stop big and on top, the
 * rest of the run small underneath. Pickup: arrive, tick each order you were handed, confirm.
 * Drop-off: arrive, collect the cash if there is any, type the customer's PIN if asked, deliver.
 * Stops come in the dispatcher's order; the driver doesn't reorder them (section 47).
 */

type T = (key: Phrase, vars?: Record<string, string>) => string;

const PICKED: RunTask["state"][] = ["picked_up", "at_customer", "delivered", "failed", "cancelled"];
const ENDED: RunTask["state"][] = ["delivered", "failed", "cancelled"];

/** A pickup is done once every order there has left the branch; a drop-off once its order has ended. */
export const stopDone = (s: Stop) => (s.kind === "pickup" ? (s.tasks ?? []).every((t) => PICKED.includes(t.state)) : ENDED.includes(s.task!.state));

export const money = (lang: Lang, piasters: number) => `${lang === "ar" ? "ج.م" : "EGP"} ${(piasters / 100).toLocaleString(lang === "ar" ? "ar-EG" : "en-GB", { maximumFractionDigits: 2 })}`;

const name = (lang: Lang, b: { nameEn: string; nameAr: string }) => (lang === "ar" ? b.nameAr || b.nameEn : b.nameEn || b.nameAr);

/** Hands navigation to the phone's maps app (section 17); falls back to the written address. */
function navUrl(lat: number | null | undefined, lng: number | null | undefined, text: string | null | undefined) {
  const to = lat != null && lng != null ? `${lat},${lng}` : text;
  return to ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(to)}&travelmode=driving` : null;
}

/**
 * A wa.me link for the customer's phone: digits with the country code, Egyptian local numbers
 * (01…) getting 20. Same rule as phoneKey() in apps/api/src/orders.ts, kept here so the phone app
 * doesn't bundle API code. Customers ordering on WhatsApp often answer there faster than a call.
 */
export function whatsAppUrl(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "").replace(/^00/, "");
  if (digits.length < 8) return null;
  return `https://wa.me/${digits.startsWith("0") ? `20${digits.slice(1)}` : digits}`;
}

/** Words a refused step: a wrong PIN, a screen that's out of date, or no signal. */
function stepProblem(err: unknown): Phrase {
  if (!(err instanceof ApiError)) return "failed";
  if (err.status === 0) return "offline";
  if (err.status === 422) return /dispatcher/i.test(err.message) ? "pinLocked" : "wrongDeliveryPin";
  if (err.status === 409 || err.status === 404) return "runChanged";
  return "failed";
}

export function RunScreen({ t, lang, run, onChanged }: { t: T; lang: Lang; run: Run; onChanged: () => Promise<void> }) {
  const current = run.stops.find((s) => !stopDone(s));
  const index = current ? run.stops.indexOf(current) : -1;
  const later = run.stops.filter((s, i) => i > index && !stopDone(s));
  const [reporting, setReporting] = useState(false);
  const cash = run.stops.reduce((n, s) => n + (s.kind === "dropoff" && !ENDED.includes(s.task!.state) ? s.task!.codAmount : 0), 0);

  if (reporting && current) return <IssuePanel t={t} stop={current} onClose={() => setReporting(false)} />;

  return (
    <>
      <section className="card run">
        <p className="eyebrow">
          {t("currentRun")} · {t("stopOf", { n: String(index + 1), total: String(run.stops.length) })}
        </p>
        {current ? current.kind === "pickup" ? <PickupStop key={current.id} t={t} lang={lang} stop={current} onChanged={onChanged} /> : <DropoffStop key={current.id} t={t} lang={lang} stop={current} onChanged={onChanged} /> : <p className="muted">{t("finishing")}</p>}
        {current && (
          <button className="link problem" onClick={() => setReporting(true)}>
            {t("reportProblem")}
          </button>
        )}
      </section>
      {(later.length > 0 || cash > 0) && (
        <section className="card then">
          {later.length > 0 && <h2>{t("then")}</h2>}
          <ol>
            {later.map((s) => (
              <li key={s.id}>{s.kind === "pickup" ? t("pickupAt", { place: s.branch ? name(lang, s.branch) : "" }) : t("orderRef", { ref: s.task!.orderRef }) + (s.address?.area ? ` · ${s.address.area}` : "")}</li>
            ))}
          </ol>
          {cash > 0 && <p className="muted">{t("cashToCollect", { amount: money(lang, cash) })}</p>}
        </section>
      )}
    </>
  );
}

/**
 * Saves the driver's taps as steps and sends them (see queue.ts): without signal they wait on the
 * phone and the screen moves on anyway. A delivery PIN is checked by Crumb, so that one step needs
 * signal there and then (PRD section 74). Afterwards the run reloads, so a refused step shows.
 */
function useStep(onChanged: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);
  const run = async (steps: { task: RunTask; action: TaskStep; pin?: string }[]) => {
    setBusy(true);
    setError(null);
    try {
      const withPin = steps.find((s) => s.pin !== undefined);
      if (withPin) {
        try {
          const r = await api.taskStep(withPin.task.id, withPin.action, opId(), new Date().toISOString(), withPin.pin);
          if (r.conflict) setError("runChanged");
        } catch (err) {
          setError(err instanceof ApiError && err.status === 0 ? "pinNeedsSignal" : stepProblem(err));
        }
      } else {
        for (const s of steps) enqueue({ taskId: s.task.id, action: s.action });
        const r = await flush();
        if (r.refused[0]) setError(stepProblem(new ApiError(r.refused[0].status, r.refused[0].message)));
        else if (r.conflicts) setError("runChanged");
      }
      await onChanged();
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function PickupStop({ t, lang, stop, onChanged }: { t: T; lang: Lang; stop: Stop; onChanged: () => Promise<void> }) {
  const waiting = (stop.tasks ?? []).filter((x) => !PICKED.includes(x.state));
  const arrived = waiting.every((x) => x.state === "at_pickup");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const { busy, error, run } = useStep(onChanged);
  const nav = navUrl(stop.branch?.lat, stop.branch?.lng, stop.branch?.address);
  const toggle = (id: string) => setTicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <>
      <h1>{t("pickupAt", { place: stop.branch ? name(lang, stop.branch) : "" })}</h1>
      {stop.branch?.address && <p className="muted">{stop.branch.address}</p>}
      {nav && (
        <a className="button secondary" href={nav} target="_blank" rel="noreferrer">
          {t("navigate")}
        </a>
      )}
      {!arrived ? (
        <button className="primary big" disabled={busy} onClick={() => run(waiting.filter((x) => x.state === "assigned").map((task) => ({ task, action: "ARRIVE_PICKUP" })))}>
          {t("arrivedPickup")}
        </button>
      ) : (
        <fieldset>
          <legend>{t("confirmReceived")}</legend>
          {waiting.map((x) => (
            <label key={x.id} className="choice">
              <input type="checkbox" checked={ticked.has(x.id)} onChange={() => toggle(x.id)} />
              {t("orderRef", { ref: x.orderRef })}
            </label>
          ))}
        </fieldset>
      )}
      {error && <p className="error">{t(error)}</p>}
      {arrived && (
        <button className="primary big" disabled={busy || !ticked.size} onClick={() => run(waiting.filter((x) => ticked.has(x.id)).map((task) => ({ task, action: "PICK_UP" })))}>
          {ticked.size && ticked.size < waiting.length ? t("confirmSomePickup", { n: String(ticked.size) }) : t("confirmPickup")}
        </button>
      )}
    </>
  );
}

function DropoffStop({ t, lang, stop, onChanged }: { t: T; lang: Lang; stop: Stop; onChanged: () => Promise<void> }) {
  const task = stop.task!;
  const where = stop.address!;
  const arrived = task.state === "at_customer";
  const cod = task.codAmount > 0;
  const [collected, setCollected] = useState(false);
  const [pin, setPin] = useState("");
  const { busy, error, run } = useStep(onChanged);
  const nav = navUrl(where.lat, where.lng, where.text);
  const ready = (!cod || collected) && (!task.pinNeeded || pin.length === 4);

  return (
    <>
      <h1>{t("orderRef", { ref: task.orderRef })}</h1>
      {stop.customer?.name && <p className="big-line">{stop.customer.name}</p>}
      <dl className="address">
        {where.area && (
          <>
            <dt>{t("area")}</dt>
            <dd>{where.area}</dd>
          </>
        )}
        {where.text && (
          <>
            <dt>{t("address")}</dt>
            <dd>{where.text}</dd>
          </>
        )}
        {where.instructions.floor && (
          <>
            <dt>{t("floor")}</dt>
            <dd>{where.instructions.floor}</dd>
          </>
        )}
        {where.instructions.apartment && (
          <>
            <dt>{t("apartment")}</dt>
            <dd>{where.instructions.apartment}</dd>
          </>
        )}
        {where.instructions.landmark && (
          <>
            <dt>{t("landmark")}</dt>
            <dd>{where.instructions.landmark}</dd>
          </>
        )}
        {(where.notes || task.notes) && (
          <>
            <dt>{t("notes")}</dt>
            <dd>{[where.notes, task.notes].filter(Boolean).join(" · ")}</dd>
          </>
        )}
      </dl>
      {where.instructions.callOnArrival && <p className="notice">{t("callOnArrival")}</p>}
      <p className={`pay ${cod ? "cod" : "prepaid"}`}>{cod ? t("collectCash", { amount: money(lang, task.codAmount) }) : t("prepaid")}</p>
      <div className="row">
        {nav && (
          <a className="button secondary" href={nav} target="_blank" rel="noreferrer">
            {t("navigate")}
          </a>
        )}
        {stop.customer?.phone && (
          <a className="button secondary" href={`tel:${stop.customer.phone.replace(/[^\d+]/g, "")}`}>
            {t("callCustomer")}
          </a>
        )}
        {whatsAppUrl(stop.customer?.phone) && (
          <a className="button secondary" href={whatsAppUrl(stop.customer?.phone)!} target="_blank" rel="noreferrer">
            {t("whatsAppCustomer")}
          </a>
        )}
      </div>
      {!arrived ? (
        <button className="primary big" disabled={busy} onClick={() => run([{ task, action: "ARRIVE_CUSTOMER" }])}>
          {t("arrivedCustomer")}
        </button>
      ) : (
        <>
          {cod && (
            <label className="choice confirm-cash">
              <input type="checkbox" checked={collected} onChange={(e) => setCollected(e.target.checked)} />
              {t("collectedCash", { amount: money(lang, task.codAmount) })}
            </label>
          )}
          {task.pinNeeded && (
            <label>
              {t("deliveryPin")}
              <input type="tel" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} dir="ltr" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
              <small>{t("deliveryPinHint")}</small>
            </label>
          )}
        </>
      )}
      {error && <p className="error">{t(error)}</p>}
      {arrived && (
        <button className="primary big" disabled={busy || !ready} onClick={() => run([{ task, action: "COMPLETE_DELIVERY", pin: task.pinNeeded ? pin : undefined }])}>
          {t("delivered")}
        </button>
      )}
    </>
  );
}
