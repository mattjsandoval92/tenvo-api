import { useLayoutEffect, useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Eye, EyeOff, ArrowLeft, CheckCircle2, AlertCircle } from "lucide-react";
import { api, type Session } from "./api";
import { PolicyLinks } from "./PolicyLinks";
import { AuthBackdrop } from "./ui2/AuthBackdrop";
import "./ui2/auth.css";

function PasswordInput({
  value,
  onChange,
  label,
  autoComplete,
  testId,
  disabled
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoComplete: string;
  testId: string;
  disabled?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <label>
      {label}
      <div className="password-input-wrapper">
        <input
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          required
          disabled={disabled}
          data-testid={testId}
        />
        <button
          type="button"
          onClick={() => setShow(!show)}
          aria-label={show ? "Hide password" : "Show password"}
          aria-pressed={show}
          className="password-toggle"
          data-testid={`${testId}-toggle`}
          disabled={disabled}
        >
          {show ? <EyeOff size={20} /> : <Eye size={20} />}
        </button>
      </div>
    </label>
  );
}

function LoginForm({ onLogin, onForgot }: { onLogin: (s: Session) => void; onForgot: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/staff/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      onLogin(await api<Session>("/api/staff/me"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-card">
        <div className="tv-auth__mark" role="img" aria-label="Tenvo">tenvo<sup>®</sup></div>
        <p className="eyebrow">YOUR TENVO WORKSPACE</p>
        <h1>Welcome back</h1>
        <p className="muted">Owners, staff, and platform admins sign in here.</p>
        <form onSubmit={submit} data-testid="form-login">
          <label>Email
            <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={busy} data-testid="input-login-email" />
          </label>
          <PasswordInput
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            testId="input-login-password"
            disabled={busy}
          />
          {error && <p className="error" role="alert" aria-live="polite" data-testid="status-error">{error}</p>}
          <button className="primary mt-2" disabled={busy} data-testid="button-login-submit">
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <div className="auth-links mt-4">
          <button type="button" className="text-button" onClick={onForgot} data-testid="link-forgot-password">
            Forgot your password?
          </button>
        </div>
        <div className="tv-auth__policy"><PolicyLinks /></div>
      </section>
    </main>
  );
}

function ForgotPasswordForm({ onBack, onSuccess }: { onBack: () => void; onSuccess: () => void }) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/staff/password-reset/request", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      onSuccess();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to request password reset.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-card">
        <button type="button" className="back-button" onClick={onBack} aria-label="Back to sign in" data-testid="button-back">
          <ArrowLeft size={20} />
        </button>
        <h1 className="mt-2">Reset password</h1>
        <p className="muted">Enter your email address and we'll send you a link to reset your password.</p>
        <form onSubmit={submit} data-testid="form-forgot-password">
          <label>Email
            <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={busy} data-testid="input-forgot-email" />
          </label>
          {error && <p className="error" role="alert" aria-live="polite" data-testid="status-error">{error}</p>}
          <button className="primary mt-2" disabled={busy} data-testid="button-forgot-submit">
            {busy ? "Sending link…" : "Send reset link"}
          </button>
        </form>
      </section>
    </main>
  );
}

function ResetPasswordForm({ token, invite, onBack, onSuccess, onError }: { token: string; invite?: boolean; onBack: () => void; onSuccess: () => void; onError: (msg: string, reason: "expired"|"used"|"invalid"|"error") => void }) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    if (password.length < 12 || password.length > 128) {
      setError("Password must be 12 to 128 characters");
      return;
    }
    
    setBusy(true);
    setError("");
    try {
      await api("/api/staff/password-reset/confirm", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      onSuccess();
    } catch (cause) {
      const err = cause as Error & { payload?: Record<string, unknown> };
       const errorCode = typeof err.payload?.error === "string" ? err.payload.error : "";
       if (errorCode === "RESET_LINK_EXPIRED") {
        onError(err.message || "This password reset link has expired.", "expired");
       } else if (errorCode === "RESET_LINK_USED") {
        onError(err.message || "This password reset link has already been used.", "used");
       } else if (errorCode === "RESET_LINK_INVALID" || errorCode === "INVALID_REQUEST") {
        onError(err.message || "Invalid password reset link.", "invalid");
      } else {
        setError(err.message || "Failed to reset password.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-card">
        <button type="button" className="back-button" onClick={onBack} aria-label="Cancel reset" data-testid="button-cancel-reset">
          <ArrowLeft size={20} />
        </button>
        <h1 className="mt-2">{invite ? "Welcome to Tenvo" : "Create new password"}</h1>
        <p className="muted">{invite ? "Choose a password for your account. You'll use it with your email to sign in." : "Please enter your new password below."}</p>
        <form onSubmit={submit} data-testid="form-reset-password">
          <PasswordInput
            label="New password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            testId="input-reset-password"
            disabled={busy}
          />
          <PasswordInput
            label="Confirm new password"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            testId="input-reset-confirm"
            disabled={busy}
          />
          {error && <p className="error" role="alert" aria-live="polite" data-testid="status-error">{error}</p>}
          <button className="primary mt-2" disabled={busy} data-testid="button-reset-submit">
            {busy ? (invite ? "Setting password…" : "Resetting password…") : (invite ? "Set password" : "Reset password")}
          </button>
        </form>
      </section>
    </main>
  );
}

type AuthState =
  | { type: "login" }
  | { type: "forgot_password" }
  | { type: "forgot_password_success" }
  | { type: "reset_password"; token: string; invite?: boolean }
  | { type: "reset_password_success"; invite?: boolean }
  | { type: "reset_error"; message: string; reason: "expired" | "used" | "invalid" | "error" };

function initialAuthState(): AuthState {
    const hash = window.location.hash;
    if (hash.startsWith("#/reset-password")) {
      const query = hash.split("?")[1];
      const params = new URLSearchParams(query || "");
      const token = params.get("token");
      if (token) {
        return { type: "reset_password", token, invite: params.get("invite") === "1" };
      }
      return {
        type: "reset_error",
        message: "Invalid password reset link.",
        reason: "invalid",
      };
    }
    return { type: "login" };
}

function clearResetFragment(): void {
  window.history.replaceState(
    null,
    "",
    window.location.href.split("#", 1)[0],
  );
}

export function AuthView({ onLogin }: { onLogin: (session: Session) => void }) {
  const [state, setState] = useState<AuthState>(initialAuthState);
  useLayoutEffect(() => {
    const consumeResetFragment = () => {
      if (!window.location.hash.startsWith("#/reset-password")) return;
      const nextState = initialAuthState();
      clearResetFragment();
      setState(nextState);
    };
    consumeResetFragment();
    window.addEventListener("hashchange", consumeResetFragment);
    return () => {
      window.removeEventListener("hashchange", consumeResetFragment);
    };
  }, []);

  let content: ReactNode = null;
  if (state.type === "login") {
    content = <LoginForm onLogin={onLogin} onForgot={() => setState({ type: "forgot_password" })} />;
  }
  else if (state.type === "forgot_password") {
    content = <ForgotPasswordForm onBack={() => setState({ type: "login" })} onSuccess={() => setState({ type: "forgot_password_success" })} />;
  }
  else if (state.type === "forgot_password_success") {
    content = (
      <main className="login-shell">
        <section className="login-card status-view">
          <CheckCircle2 size={48} className="success-icon" />
          <h1>Check your email</h1>
          <p className="muted" role="status" aria-live="polite" data-testid="status-reset-requested">If a matching account exists, a reset link has been sent to its registered email address.</p>
          <button className="full-width mt-4" onClick={() => setState({ type: "login" })} data-testid="button-back-to-login">
            Return to sign in
          </button>
        </section>
      </main>
    );
  }
  else if (state.type === "reset_password") {
    content = <ResetPasswordForm token={state.token} invite={state.invite} onBack={() => setState({ type: "login" })} onSuccess={() => setState({ type: "reset_password_success", invite: state.invite })} onError={(message, reason) => setState({ type: "reset_error", message, reason })} />;
  }
  else if (state.type === "reset_password_success") {
    content = (
      <main className="login-shell">
        <section className="login-card status-view">
          <CheckCircle2 size={48} className="success-icon" />
          <h1>{state.invite ? "You're all set" : "Password reset"}</h1>
          <p className="muted">{state.invite ? "Your password is set. Sign in with your email and new password." : "Your password has been successfully reset. You can now sign in with your new password."}</p>
          <button className="primary full-width mt-4" onClick={() => setState({ type: "login" })} data-testid="button-go-to-login">
            Sign in
          </button>
        </section>
      </main>
    );
  }
  else if (state.type === "reset_error") {
    content = (
      <main className="login-shell">
        <section className="login-card status-view">
          <AlertCircle size={48} className="error-icon" />
          <h1>Link {state.reason === "expired" ? "expired" : state.reason === "used" ? "already used" : "invalid"}</h1>
          <p className="muted" role="alert" aria-live="polite" data-testid="status-error-message">{state.message}</p>
          <button className="primary full-width mt-4" onClick={() => setState({ type: "forgot_password" })} data-testid="button-request-new-link">
            Request new link
          </button>
          <button className="text-button full-width mt-2" onClick={() => setState({ type: "login" })} data-testid="button-back-to-login">
            Return to sign in
          </button>
        </section>
      </main>
    );
  }

  return <AuthFrame step={state.type}>{content}</AuthFrame>;
}

/* Shared frame for every sign-in step: Motion backdrop plus a soft hand-off between steps. */
function AuthFrame({ step, children }: { step: string; children: ReactNode }) {
  const still = useReducedMotion();
  return <div className="tv-auth">
    <AuthBackdrop />
    <AnimatePresence mode="wait" initial={!still}>
      <motion.div
        key={step}
        initial={still ? false : { opacity: 0, y: 18, scale: 0.98, filter: "blur(6px)" }}
        animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
        exit={still ? undefined : { opacity: 0, y: -10, scale: 0.99, filter: "blur(4px)" }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      >{children}</motion.div>
    </AnimatePresence>
  </div>;
}
