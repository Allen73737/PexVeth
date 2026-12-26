import { useId, useState, type FormEvent } from "react";
import { Eye, EyeOff, X } from "lucide-react";
import { PASSWORD_MIN_LENGTH } from "@pexveth/api-contracts";
import { Button, Dialog, IconButton } from "@pexveth/shared-ui";
import { ApiError } from "../../services/api";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

export type AuthMode = "sign_in" | "register" | "recover";

export function AuthDialog({ open, mode: initialMode, onClose }: { open: boolean; mode: AuthMode; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label={initialMode === "register" ? "Create account" : "Sign in"}>
      {/* Remount per opening so fields and errors start clean. */}
      {open && <AuthForm initialMode={initialMode} onDone={onClose} />}
    </Dialog>
  );
}

export function AuthForm({ initialMode, onDone }: { initialMode: AuthMode; onDone: () => void }) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { email: useId(), password: useId(), name: useId(), code: useId(), hint: useId(), error: useId() };
  const registering = mode === "register";
  const recovering = mode === "recover";
  /** The password typed is a new one, so its length matters. */
  const choosing = registering || recovering;

  const tooShort = choosing && password.length > 0 && password.length < PASSWORD_MIN_LENGTH;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    if (choosing && password.length < PASSWORD_MIN_LENGTH) {
      setError(`Use at least ${PASSWORD_MIN_LENGTH} characters for your password.`);
      return;
    }
    setPending(true);
    try {
      if (registering) await sessionActions.register(email.trim(), password, displayName.trim() || undefined);
      else if (recovering) await sessionActions.recover(email.trim(), code.trim(), password);
      else await sessionActions.signIn(email.trim(), password);
      notify({ tone: "success", title: registering ? "Account created" : recovering ? "Password changed. You're signed in" : "Signed in" });
      onDone();
    } catch (err) {
      setError(describe(err));
      setPassword("");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="auth" onSubmit={(e) => void submit(e)} noValidate aria-describedby={error ? ids.error : undefined}>
      <header className="auth__header">
        <div>
          <h2 className="auth__title">{registering ? "Create your PexVeth account" : recovering ? "Set a new password" : "Sign in to PexVeth"}</h2>
          <p className="auth__subtitle">
            {registering
              ? "An account syncs settings and history across devices. Local features work without one."
              : recovering
                ? "Use one of the recovery codes you saved. Every other device is signed out."
                : "Welcome back. Your local work stays on this device either way."}
          </p>
        </div>
        <IconButton label="Close" onClick={onDone}>
          <X size={16} strokeWidth={1.75} />
        </IconButton>
      </header>

      {registering && (
        <div className="field">
          <label className="field__label" htmlFor={ids.name}>
            Name <span className="field__optional">optional</span>
          </label>
          <input
            id={ids.name}
            className="input"
            autoComplete="name"
            maxLength={80}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>
      )}

      <div className="field">
        <label className="field__label" htmlFor={ids.email}>
          Email
        </label>
        <input
          id={ids.email}
          className="input"
          type="email"
          autoComplete="email"
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>

      {recovering && (
        <div className="field">
          <label className="field__label" htmlFor={ids.code}>
            Recovery code
          </label>
          <input id={ids.code} className="input" autoComplete="one-time-code" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
      )}

      <div className="field">
        <label className="field__label" htmlFor={ids.password}>
          {recovering ? "New password" : "Password"}
        </label>
        <div className="input-group">
          <input
            id={ids.password}
            className="input"
            type={showPassword ? "text" : "password"}
            autoComplete={choosing ? "new-password" : "current-password"}
            required
            aria-invalid={tooShort || undefined}
            aria-describedby={choosing ? ids.hint : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <IconButton label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((v) => !v)}>
            {showPassword ? <EyeOff size={15} strokeWidth={1.75} /> : <Eye size={15} strokeWidth={1.75} />}
          </IconButton>
        </div>
        {choosing && (
          <p id={ids.hint} className={tooShort ? "field__hint field__hint--warn" : "field__hint"}>
            At least {PASSWORD_MIN_LENGTH} characters. A short phrase is easier to remember than symbols.
          </p>
        )}
      </div>

      {error && (
        <p id={ids.error} className="auth__error" role="alert">
          {error}
        </p>
      )}

      <Button type="submit" variant="primary" disabled={pending || !email || !password || (recovering && !code.trim())} className="auth__submit">
        {pending ? (registering ? "Creating account…" : recovering ? "Changing password…" : "Signing in…") : registering ? "Create account" : recovering ? "Set password and sign in" : "Sign in"}
      </Button>

      {mode === "sign_in" && (
        <p className="auth__switch">
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode("recover");
              setPassword("");
              setError(null);
            }}
          >
            Forgot your password?
          </button>
        </p>
      )}

      <p className="auth__switch">
        {registering ? "Already have an account?" : recovering ? "Remembered it?" : "New to PexVeth?"}{" "}
        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(choosing ? "sign_in" : "register");
            setError(null);
          }}
        >
          {choosing ? "Sign in" : "Create an account"}
        </button>
      </p>
    </form>
  );
}

function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "rate_limited") {
      const wait = Number(err.details?.retryAfterSeconds);
      return Number.isFinite(wait) && wait > 0
        ? `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? "s" : ""}.`
        : err.message;
    }
    if (err.code === "validation_failed") return "Check your email address and password, then try again.";
    return err.message;
  }
  return "Something went wrong. Try again.";
}
