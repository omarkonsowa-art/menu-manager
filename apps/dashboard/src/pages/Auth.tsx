import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { api } from "../api";
import { useSession } from "../session";
import { Notice, useAction } from "../ui";

function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-card">
        <p className="brand-mark">Menu Manager</p>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function SignIn() {
  const { reload } = useSession();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => api("POST", "/auth/login", { email, password }));
    if (ok) {
      await reload();
      navigate(from && from !== "/sign-in" ? from : "/");
    }
  };

  return (
    <AuthCard title="Sign in">
      <form onSubmit={submit} className="stack">
        <label>
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <Notice kind="error">{error}</Notice>
        <button className="primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <Link to="/forgot-password">Forgot your password?</Link>
      </form>
    </AuthCard>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("POST", "/auth/forgot-password", { email }))) setSent(true);
  };
  return (
    <AuthCard title="Reset your password">
      {sent ? (
        <Notice kind="success">If that email has an account, we've sent a link to set a new password. It works for one hour.</Notice>
      ) : (
        <form onSubmit={submit} className="stack">
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <Notice kind="error">{error}</Notice>
          <button className="primary" disabled={busy}>
            Send reset link
          </button>
        </form>
      )}
      <Link to="/sign-in">Back to sign in</Link>
    </AuthCard>
  );
}

/** Shared by "accept invitation" and "reset password": both set a password from an emailed token. */
function SetPassword({ mode }: { mode: "invite" | "reset" }) {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { reload } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const { busy, error, setError, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError("The two passwords don't match.");
    const path = mode === "invite" ? "/auth/accept-invite" : "/auth/reset-password";
    const ok = await run(() => api("POST", path, mode === "invite" ? { token, password, name } : { token, password }));
    if (ok) {
      await reload();
      navigate("/");
    }
  };

  if (!token) return <AuthCard title="Link not valid"><Notice kind="error">This link is missing its code. Open it again from the email.</Notice></AuthCard>;

  return (
    <AuthCard title={mode === "invite" ? "Welcome. Set your password" : "Choose a new password"}>
      <form onSubmit={submit} className="stack">
        {mode === "invite" && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
        )}
        <label>
          New password
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} />
          <small className="muted">At least 10 characters.</small>
        </label>
        <label>
          Type it again
          <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </label>
        <Notice kind="error">{error}</Notice>
        <button className="primary" disabled={busy}>
          {mode === "invite" ? "Set password and sign in" : "Save and sign in"}
        </button>
      </form>
    </AuthCard>
  );
}

export const AcceptInvite = () => <SetPassword mode="invite" />;
export const ResetPassword = () => <SetPassword mode="reset" />;
