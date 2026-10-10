import { useState, type FormEvent } from "react";
import { api, get, type NotificationPreference } from "../api";
import { useSession } from "../session";
import { CopyButton, Loading, Notice, dateTime, useAction, useLoad } from "../ui";

export function Account() {
  const { me } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setDone(false);
    if (await run(() => api("POST", "/auth/change-password", { currentPassword: current, newPassword: next }))) {
      setDone(true);
      setCurrent("");
      setNext("");
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Your account</h1>
          <p className="muted">
            {me?.user.name} · {me?.user.email}
          </p>
        </div>
      </div>
      {me && me.grants.length > 0 && (
        <section className="card">
          <h2>Your access</h2>
          <ul>
            {me.grants.map((g) => (
              <li key={g.id}>
                {g.roleName} ({g.scopeType === "organization" ? "all brands" : g.scopeType}){g.expiresAt ? `, until ${dateTime(g.expiresAt)}` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}
      <form className="card stack narrow-form" onSubmit={submit}>
        <h2>Change password</h2>
        <label>
          Current password
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </label>
        <label>
          New password
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />
        </label>
        <Notice kind="error">{error}</Notice>
        {done && <Notice kind="success">Password changed. You've been signed out on your other devices.</Notice>}
        <button className="primary" disabled={busy}>
          Change password
        </button>
      </form>
      <TwoStep />
      <EmailPreferences />
    </>
  );
}

/**
 * Two-step sign-in with an authenticator app: after the password, a 6-digit code from the phone.
 * Setup shows a QR code to scan, checks one code, then shows ten recovery codes once.
 */
function TwoStep() {
  const { me, reload } = useSession();
  const status = useLoad(() => get<{ enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number }>("/auth/two-step"), []);
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const { busy, error, run } = useAction();
  const important = me?.user.kind === "platform" || me?.grants.some((g) => g.scopeType === "organization");

  const start = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api<{ secret: string; qrSvg: string }>("POST", "/auth/two-step/start", { password }));
    if (r) {
      setSetup(r);
      setPassword("");
    }
  };
  const enable = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api<{ recoveryCodes: string[] }>("POST", "/auth/two-step/enable", { code }));
    if (r) {
      setCodes(r.recoveryCodes);
      setSetup(null);
      setCode("");
      await Promise.all([status.reload(), reload()]);
    }
  };
  const renew = async () => {
    const r = await run(() => api<{ recoveryCodes: string[] }>("POST", "/auth/two-step/recovery-codes", { code }));
    if (r) {
      setCodes(r.recoveryCodes);
      setCode("");
      await status.reload();
    }
  };
  const disable = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("POST", "/auth/two-step/disable", { password, code }))) {
      setTurningOff(false);
      setPassword("");
      setCode("");
      setCodes(null);
      await Promise.all([status.reload(), reload()]);
    }
  };

  const s = status.data;
  return (
    <section className="card stack narrow-form">
      <h2>Two-step sign-in</h2>
      {!s ? (
        <Loading />
      ) : codes ? (
        <>
          <Notice kind="success">Two-step sign-in is on. Save these recovery codes somewhere safe, away from your phone.</Notice>
          <p className="muted small">Each code works once, in place of the 6-digit code, if you lose your phone. They won't be shown again.</p>
          <ul className="recovery-codes" dir="ltr">
            {codes.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
          <div className="row-end">
            <CopyButton text={codes.join("\n")} />
            <button className="primary" onClick={() => setCodes(null)}>
              I've saved them
            </button>
          </div>
        </>
      ) : s.enabled ? (
        <>
          <p>
            <span className="pill ok">On</span> since {dateTime(s.enabledAt)}. You'll need a code from your authenticator app each time you sign in.
          </p>
          <p className="muted small">{s.recoveryCodesLeft} recovery {s.recoveryCodesLeft === 1 ? "code" : "codes"} left.</p>
          <label>
            Code from your app (to make new recovery codes or turn this off)
            <input inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} placeholder="123 456" />
          </label>
          {turningOff && (
            <form className="stack" onSubmit={disable}>
              <label>
                Your password
                <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </label>
              <Notice kind="error">{error}</Notice>
              <div className="row-end">
                <button type="button" className="ghost" onClick={() => setTurningOff(false)}>
                  Cancel
                </button>
                <button className="danger-solid" disabled={busy || !code.trim()}>
                  Turn off two-step sign-in
                </button>
              </div>
            </form>
          )}
          {!turningOff && <Notice kind="error">{error}</Notice>}
          {!turningOff && (
            <div className="row-end">
              <button className="ghost" disabled={busy || !code.trim()} onClick={() => void renew()}>
                New recovery codes
              </button>
              <button className="ghost danger" onClick={() => setTurningOff(true)}>
                Turn off…
              </button>
            </div>
          )}
        </>
      ) : setup ? (
        <form className="stack" onSubmit={enable}>
          <p>1. Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or similar) and scan this code.</p>
          <div className="totp-qr" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
          <p className="muted small">
            Can't scan? Type this key into the app instead: <code dir="ltr">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </p>
          <label>
            2. Type the 6-digit code the app shows
            <input inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} required placeholder="123 456" />
          </label>
          <Notice kind="error">{error}</Notice>
          <div className="row-end">
            <button type="button" className="ghost" onClick={() => setSetup(null)}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              Turn on
            </button>
          </div>
        </form>
      ) : (
        <form className="stack" onSubmit={start}>
          <p className="muted">
            After your password, you'll also type a 6-digit code from an app on your phone, so a stolen password alone can't get in.
            {important && " Recommended for Owners and platform admins, who can change everything."}
          </p>
          <label>
            Your password, to start
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          <Notice kind="error">{error}</Notice>
          <div className="row-end">
            <button className="primary" disabled={busy}>
              Set up two-step sign-in
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Which notifications also come by email. The inbox always gets everything, so nothing is ever missed. */
function EmailPreferences() {
  const { data, error, setData } = useLoad(() => get<NotificationPreference[]>("/notifications/preferences"), []);
  const action = useAction();

  const toggle = async (event: string, email: boolean) => {
    const next = await action.run(() => api<NotificationPreference[]>("PUT", "/notifications/preferences", { email: { [event]: email } }));
    if (next) setData(next);
  };

  return (
    <section className="card narrow-form">
      <h2>Email notifications</h2>
      <p className="muted">Everything always appears in your inbox. Choose what also comes by email.</p>
      <Notice kind="error">{error ?? action.error}</Notice>
      {!data ? (
        !error && <Loading what="your preferences" />
      ) : (
        <ul className="prefs">
          {data.map((p) => (
            <li key={p.event}>
              <label>
                <input type="checkbox" checked={p.email} disabled={action.busy} onChange={(e) => void toggle(p.event, e.target.checked)} />
                <span>
                  {p.label}
                  <span className="block small muted">{p.description}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
