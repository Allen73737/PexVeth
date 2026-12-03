import { useId, useState, type FormEvent } from "react";
import { Eye, EyeOff, X } from "lucide-react";
import { PASSWORD_MIN_LENGTH } from "@pexveth/api-contracts";
import { Button, Dialog, IconButton } from "@pexveth/shared-ui";
import { ApiError } from "../../services/api";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

export type AuthMode = "sign_in" | "register";

export function AuthDialog({ open, mode: initialMode, onClose }: { open: boolean; mode: AuthMode; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label={initialMode === "sign_in" ? "Sign in" : "Create account"}>
      {/* Remount per opening so fields and errors start clean. */}
      {open && <AuthForm initialMode={initialMode} onDone={onClose} />}
    </Dialog>
  );
}

function AuthForm({ initialMode, onDone }: { initialMode: AuthMode; onDone: () => void }) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { email: useId(), password: useId(), name: useId(), hint: useId(), error: useId() };
  const registering = mode === "register";

  const tooShort = registering && password.length > 0 && password.length < PASSWORD_MIN_LENGTH;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    if (registering && password.length < PASSWORD_MIN_LENGTH) {
      setError(`Use at least ${PASSWORD_MIN_LENGTH} characters for your password.`);
      return;
    }
    setPending(true);
    try {
      if (registering) await sessionActions.register(email.trim(), password, displayName.trim() || undefined);
      else await sessionActions.signIn(email.trim(), password);
      notify({ tone: "success", title: registering ? "Account created" : "Signed in" });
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
          <h2 className="auth__title">{registering ? "Create your PexVeth account" : "Sign in to PexVeth"}</h2>
          <p className="auth__subtitle">
            {registering
              ? "An account syncs settings and history across devices. Local features work without one."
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

      <div className="field">
        <label className="field__label" htmlFor={ids.password}>
          Password
        </label>
        <div className="input-group">
          <input
            id={ids.password}
            className="input"
            type={showPassword ? "text" : "password"}
            autoComplete={registering ? "new-password" : "current-password"}
            required
            aria-invalid={tooShort || undefined}
            aria-describedby={registering ? ids.hint : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <IconButton label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((v) => !v)}>
            {showPassword ? <EyeOff size={15} strokeWidth={1.75} /> : <Eye size={15} strokeWidth={1.75} />}
          </IconButton>
        </div>
        {registering && (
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

      <Button type="submit" variant="primary" disabled={pending || !email || !password} className="auth__submit">
        {pending ? (registering ? "Creating account…" : "Signing in…") : registering ? "Create account" : "Sign in"}
      </Button>

      <p className="auth__switch">
        {registering ? "Already have an account?" : "New to PexVeth?"}{" "}
        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(registering ? "sign_in" : "register");
            setError(null);
          }}
        >
          {registering ? "Sign in" : "Create an account"}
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
