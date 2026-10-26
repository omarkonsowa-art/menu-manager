import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { ApiError, api } from "../api";
import { useSession } from "../session";
import { LangSwitch, t } from "../i18n";
import { Notice, useAction } from "../ui";
import { isDispatchHost } from "../hosts";

function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-card">
        <LangSwitch />
        <p className="brand-mark">{isDispatchHost() ? t("Crumb Dispatch") : t("Menu Manager")}</p>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function SignIn() {
  const { reload } = useSession();
  const navigate = useNavigate();
  const state = useLocation().state as { from?: string; reset?: boolean } | null;
  const from = state?.from;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Two-step sign-in: after a right password, the server asks for the code from the authenticator app.
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(async () => {
      try {
        return await api("POST", "/auth/login", { email, password, ...(needCode ? { code } : {}) });
      } catch (err) {
        if (err instanceof ApiError && err.body.twoStep) {
          const first = !needCode;
          setNeedCode(true);
          // The first ask isn't an error, just the next step.
          if (first) return undefined;
        }
        throw err;
      }
    });
    if (ok) {
      await reload();
      navigate(from && from !== "/sign-in" ? from : "/");
    }
  };

  return (
    <AuthCard title={t("Sign in")}>
      <form onSubmit={submit} className="stack">
        {state?.reset && <Notice kind="success">{t("New password saved. Sign in with it and a code from your authenticator app.")}</Notice>}
        <label>
          {t("Email")}
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label>
          {t("Password")}
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {needCode && (
          <label>
            {t("Code from your authenticator app")}
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <input inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus placeholder="123 456" />
            <small className="muted">{t("Lost your phone? Type one of your recovery codes instead.")}</small>
          </label>
        )}
        <Notice kind="error">{error}</Notice>
        <button className="primary" disabled={busy}>
          {busy ? t("Signing in…") : needCode ? t("Verify and sign in") : t("Sign in")}
        </button>
        <Link to="/forgot-password">{t("Forgot your password?")}</Link>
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
    <AuthCard title={t("Reset your password")}>
      {sent ? (
        <Notice kind="success">{t("If that email has an account, we've sent a link to set a new password. It works for one hour.")}</Notice>
      ) : (
        <form onSubmit={submit} className="stack">
          <label>
            {t("Email")}
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <Notice kind="error">{error}</Notice>
          <button className="primary" disabled={busy}>
            {t("Send reset link")}
          </button>
        </form>
      )}
      <Link to="/sign-in">{t("Back to sign in")}</Link>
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
    if (password !== confirm) return setError(t("The two passwords don't match."));
    const path = mode === "invite" ? "/auth/accept-invite" : "/auth/reset-password";
    const ok = await run(() => api<{ twoStep?: boolean }>("POST", path, mode === "invite" ? { token, password, name } : { token, password }));
    // With two-step sign-in on, a reset link doesn't sign in by itself: sign in with the new password and a code.
    if (ok?.twoStep) navigate("/sign-in", { state: { reset: true } });
    else if (ok) {
      await reload();
      navigate("/");
    }
  };

  if (!token) return <AuthCard title={t("Link not valid")}><Notice kind="error">{t("This link is missing its code. Open it again from the email.")}</Notice></AuthCard>;

  return (
    <AuthCard title={mode === "invite" ? t("Welcome. Set your password") : t("Choose a new password")}>
      <form onSubmit={submit} className="stack">
        {mode === "invite" && (
          <label>
            {t("Your name")}
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
        )}
        <label>
          {t("New password")}
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} />
          <small className="muted">{t("At least 10 characters.")}</small>
        </label>
        <label>
          {t("Type it again")}
          <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </label>
        <Notice kind="error">{error}</Notice>
        <button className="primary" disabled={busy}>
          {mode === "invite" ? t("Set password and sign in") : t("Save and sign in")}
        </button>
      </form>
    </AuthCard>
  );
}

export const AcceptInvite = () => <SetPassword mode="invite" />;
export const ResetPassword = () => <SetPassword mode="reset" />;
