import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useSession } from "../session";
import { Notice, dateTime, useAction } from "../ui";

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
    </>
  );
}
