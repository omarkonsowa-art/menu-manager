import { useState, type FormEvent } from "react";
import { api, get } from "../api";
import { lang, t, tn } from "../i18n";
import { useSession } from "../session";
import { dateTime, money, Notice, useAction } from "../ui";
import { signed, lp } from "./loyaltyModel";
import type { CustomerLookup } from "./orderEntry";

interface Redemption {
  id: string;
  reward: { kind: "discount" | "product" | "other"; name: { en: string; ar: string }; valueMinor: number };
  tokens: number;
  state: "initiated" | "reserved" | "confirmed" | "fulfilled" | "cancelled" | "expired" | "reversed";
  code: string;
  orderId: string | null;
  reservedUntil: string;
  confirmedAt: string | null;
}
interface CodeAnswer {
  redemption: Redemption;
  customer: { name: string | null; phone: string | null } | null;
}
interface Summary {
  enabled: boolean;
  level?: { level: number; xp: number };
  rank?: { name: { en: string; ar: string } };
  tokens?: { available: number; reserved?: number };
}

const ADJUST_REASONS = ["goodwill", "complaint", "correction", "missing_order", "fraud", "migration", "other"] as const;
const reasonLabel = (r: (typeof ADJUST_REASONS)[number]) =>
  ({ goodwill: t("Goodwill"), complaint: t("Complaint"), correction: t("Correction"), missing_order: t("Order that didn't count"), fraud: t("Fraud"), migration: t("Moved from the old program"), other: t("Other") })[r];
const stateLabel = (s: Redemption["state"]) =>
  ({ initiated: t("Started"), reserved: t("Held"), confirmed: t("Confirmed"), fulfilled: t("Handed over"), cancelled: t("Cancelled"), expired: t("Ran out"), reversed: t("Reversed") })[s];


/**
 * The loyalty desk, for staff at the till: look up the code a guest shows and confirm or hand over
 * the reward, or give it back; and find a guest by phone to correct their tokens or XP with a reason.
 */
export function LoyaltyDesk() {
  const { can } = useSession();
  return (
    <div className="stack">
      {can("loyalty.redeem") && <CodeLookup />}
      {can("loyalty.adjust") && can("customers.view") && <GuestAdjust />}
    </div>
  );
}

function CodeLookup() {
  const [code, setCode] = useState("");
  const [found, setFound] = useState<CodeAnswer | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  const ar = lang() === "ar";

  const look = async (e?: FormEvent) => {
    e?.preventDefault();
    setDone(null);
    setFound(null);
    const c = code.trim().toUpperCase();
    if (!c) return;
    const r = await action.run(() => get<CodeAnswer>(`/loyalty/redemptions/by-code/${encodeURIComponent(c)}`));
    if (r) setFound(r);
  };
  const act = async (path: "confirm" | "fulfill" | "cancel", body: Record<string, unknown>, message: string) => {
    if (!found) return;
    const r = await action.run(() => api<{ redemption: Redemption }>("POST", `/loyalty/redemptions/${found.redemption.id}/${path}`, body));
    if (r) {
      setFound({ ...found, redemption: { ...found.redemption, ...r.redemption } });
      setDone(message);
    }
  };

  const r = found?.redemption;
  const held = r?.state === "reserved" && Date.parse(r.reservedUntil) > Date.now();
  return (
    <section className="card stack" aria-label={t("Reward code")}>
      <h2>{t("Reward code")}</h2>
      <p className="muted">{t("The guest shows a code from the app. Look it up, then confirm it and hand the reward over.")}</p>
      <form className="row-end" style={{ justifyContent: "flex-start" }} onSubmit={(e) => void look(e)}>
        <input dir="ltr" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="K7Q2MX" maxLength={12} autoCapitalize="characters" style={{ maxWidth: 180, letterSpacing: 2 }} aria-label={t("Reward code")} />
        <button type="submit" className="primary" disabled={action.busy}>
          {t("Look up")}
        </button>
      </form>
      <Notice kind="error">{action.error}</Notice>
      <Notice kind="success">{done}</Notice>
      {r && found && (
        <div className="stack-sm">
          <p>
            <strong>{ar ? r.reward.name.ar || r.reward.name.en : r.reward.name.en || r.reward.name.ar}</strong>
            <span className="muted">
              {" · "}
              {tnTokens(r.tokens)}
              {r.reward.valueMinor > 0 && ` · ${money(r.reward.valueMinor)}`}
            </span>
          </p>
          <p className="small">
            {found.customer?.name || t("Guest")} <span dir="ltr">{found.customer?.phone ?? ""}</span>
          </p>
          <p className="small">
            <span className="pill">{held || r.state !== "reserved" ? stateLabel(r.state) : stateLabel("expired")}</span>{" "}
            <span className="muted">{held ? t("Held until {time}", { time: dateTime(r.reservedUntil) }) : r.confirmedAt ? t("Confirmed {time}", { time: dateTime(r.confirmedAt) }) : ""}</span>
          </p>
          {r.reward.kind === "discount" && r.orderId && <p className="small muted">{t("Already taken off an online order.")}</p>}
          <div className="row-end" style={{ justifyContent: "flex-start" }}>
            {held && (
              <button type="button" className="primary" disabled={action.busy} onClick={() => void act("confirm", {}, t("Confirmed. The tokens are spent."))}>
                {t("Confirm")}
              </button>
            )}
            {r.state === "confirmed" && (
              <button type="button" className="primary" disabled={action.busy} onClick={() => void act("fulfill", {}, t("Marked as handed over."))}>
                {t("Hand over")}
              </button>
            )}
            {held && (
              <button type="button" disabled={action.busy} onClick={() => void act("cancel", { reason: "Cancelled at the till" }, t("Cancelled. The tokens went back to the guest."))}>
                {t("Cancel and give tokens back")}
              </button>
            )}
            {(r.state === "confirmed" || r.state === "fulfilled") && (
              <button type="button" className="link danger" disabled={action.busy} onClick={() => void act("cancel", { reverse: true, reason: "Reversed at the till" }, t("Reversed. The tokens went back to the guest."))}>
                {t("Reverse")}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

const tnTokens = (n: number) => tn(n, "{n} token", "{n} tokens", { n: n.toLocaleString("en-US") });

function GuestAdjust() {
  const [phone, setPhone] = useState("");
  const [guest, setGuest] = useState<{ id: string; name: string | null; phone: string | null; summary: Summary | null } | null>(null);
  const [missing, setMissing] = useState(false);
  const [tokens, setTokens] = useState("");
  const [xp, setXp] = useState("");
  const [reason, setReason] = useState<(typeof ADJUST_REASONS)[number] | "">("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  const ar = lang() === "ar";

  const find = async (e?: FormEvent) => {
    e?.preventDefault();
    setDone(null);
    setGuest(null);
    setMissing(false);
    if (!phone.trim()) return;
    const r = await action.run(async () => {
      const l = await get<CustomerLookup>(`/customers/lookup?phone=${encodeURIComponent(phone.trim())}`);
      if (!l.customer) return null;
      const summary = await get<Summary>(lp(`/customers/${l.customer.id}/loyalty`)).catch(() => null);
      return { ...l.customer, summary };
    });
    if (r) setGuest(r);
    else if (r === null) setMissing(true);
  };

  const adjust = async (e: FormEvent) => {
    e.preventDefault();
    if (!guest) return;
    const dt = signed(tokens);
    const dx = signed(xp);
    if (dt === null || dx === null) return action.setError(t("Type whole numbers, like 50 or -20"));
    if (!dt && !dx) return action.setError(t("Change the tokens, the XP or both"));
    if (!reason) return action.setError(t("Pick a reason"));
    if (!note.trim()) return action.setError(t("Write a note saying why"));
    const summary = await action.run(() => api<Summary>("POST", lp(`/customers/${guest.id}/loyalty/adjustments`), { tokens: dt, xp: dx, reason, note: note.trim() }));
    if (summary) {
      setGuest({ ...guest, summary });
      setTokens("");
      setXp("");
      setNote("");
      setReason("");
      setDone(t("Saved. The change is in the guest's history with your name and reason."));
    }
  };

  const s = guest?.summary;
  return (
    <section className="card stack" aria-label={t("Correct a guest's tokens")}>
      <h2>{t("Correct a guest's tokens")}</h2>
      <p className="muted">{t("For a missed order, a complaint or a mistake. Every change needs a reason and stays in the guest's history.")}</p>
      <form className="row-end" style={{ justifyContent: "flex-start" }} onSubmit={(e) => void find(e)}>
        <input type="tel" inputMode="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01xxxxxxxxx" style={{ maxWidth: 220 }} aria-label={t("Phone")} />
        <button type="submit" disabled={action.busy}>
          {t("Find guest")}
        </button>
      </form>
      {missing && <p className="muted">{t("No guest with that phone number yet.")}</p>}
      <Notice kind="error">{action.error}</Notice>
      <Notice kind="success">{done}</Notice>
      {guest && (
        <form className="stack" onSubmit={(e) => void adjust(e)}>
          <p>
            <strong>{guest.name || t("Guest")}</strong> <span className="muted" dir="ltr">{guest.phone ?? ""}</span>
            {s?.enabled && s.level && s.rank && s.tokens && (
              <span className="muted">
                {" · "}
                {t("Level {level} {rank}", { level: s.level.level, rank: ar ? s.rank.name.ar : s.rank.name.en })}
                {" · "}
                {tnTokens(s.tokens.available)}
                {" · "}
                <span dir="ltr">{`${s.level.xp.toLocaleString("en-US")} XP`}</span>
              </span>
            )}
          </p>
          <div className="grid-2">
            <label>
              {t("Tokens (+ adds, - takes away)")}
              <input dir="ltr" inputMode="numeric" value={tokens} onChange={(e) => setTokens(e.target.value)} placeholder="+50" />
            </label>
            <label>
              {t("XP (+ adds, - takes away)")}
              <input dir="ltr" inputMode="numeric" value={xp} onChange={(e) => setXp(e.target.value)} placeholder="0" />
            </label>
            <label>
              {t("Reason")}
              <select value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
                <option value="">{t("Pick a reason")}</option>
                {ADJUST_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {reasonLabel(r)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Note")}
              <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={t("What happened")} />
            </label>
          </div>
          <div className="row-end" style={{ justifyContent: "flex-start" }}>
            <button type="submit" className="primary" disabled={action.busy}>
              {t("Save change")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
