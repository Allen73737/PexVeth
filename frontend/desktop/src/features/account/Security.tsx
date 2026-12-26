import { useId, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, KeyRound } from "lucide-react";
import { API_PATHS, PASSWORD_MIN_LENGTH, RecoveryCodesResponseSchema, RecoveryStateSchema } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

const RECOVERY_KEY = ["auth", "recovery"] as const;

/** Change the password while signed in (D-036). */
export function PasswordPanel() {
  const queryClient = useQueryClient();
  const ids = { current: useId(), next: useId(), again: useId() };
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const change = useMutation({
    mutationFn: () => sessionActions.request<void>(API_PATHS.authPassword, { method: "POST", body: { currentPassword: current, newPassword: next } }),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setAgain("");
      notify({ tone: "success", title: "Password changed", description: "Your other devices were signed out." });
      void queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
    },
  });
  const problem = next.length < PASSWORD_MIN_LENGTH ? `Use at least ${PASSWORD_MIN_LENGTH} characters.` : next !== again ? "The two new passwords are different." : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (current && !problem) change.mutate();
  };
  const field = (id: string, label: string, value: string, set: (v: string) => void, auto: string) => (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="input" type="password" autoComplete={auto} value={value} onChange={(e) => set(e.target.value)} />
    </div>
  );
  return (
    <form className="panel" onSubmit={submit} aria-label="Change password">
      <h3 className="panel__title">Password</h3>
      <p className="panel__hint">Changing it signs out your other devices.</p>
      {field(ids.current, "Current password", current, setCurrent, "current-password")}
      {field(ids.next, "New password", next, setNext, "new-password")}
      {field(ids.again, "New password again", again, setAgain, "new-password")}
      {again && problem && <p className="field__hint field__hint--warn">{problem}</p>}
      {change.isError && (
        <p className="auth__error" role="alert">
          {change.error.message}
        </p>
      )}
      <Button type="submit" disabled={!current || !!problem || change.isPending}>
        {change.isPending ? "Changing…" : "Change password"}
      </Button>
    </form>
  );
}

/** Codes to get back in without the password. They are shown once. */
export function RecoveryPanel({ email }: { email: string }) {
  const queryClient = useQueryClient();
  const passwordId = useId();
  const [password, setPassword] = useState("");
  const state = useQuery({ queryKey: RECOVERY_KEY, queryFn: async () => RecoveryStateSchema.parse(await sessionActions.request(API_PATHS.authRecovery)) });
  const create = useMutation({
    mutationFn: async () => RecoveryCodesResponseSchema.parse(await sessionActions.request(API_PATHS.authRecovery, { method: "POST", body: { password } })).codes,
    onSuccess: () => {
      setPassword("");
      void queryClient.invalidateQueries({ queryKey: RECOVERY_KEY });
    },
  });
  const codes = create.data;
  const text = () => `PexVeth recovery codes for ${email}\nEach works once.\n\n${codes?.join("\n")}\n`;
  const save = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "pexveth-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };
  const remaining = state.data?.remaining ?? 0;
  return (
    <div className="panel">
      <h3 className="panel__title">Recovery codes</h3>
      <p className="panel__hint">If you forget your password, one of these codes sets a new one. PexVeth has no other way to let you back in.</p>
      {state.isPending ? (
        <Spinner label="Checking recovery codes" />
      ) : state.isError ? (
        <p className="auth__error">{state.error.message}</p>
      ) : codes ? (
        <>
          <p className="callout callout--warning" role="status">
            Save these now. They won't be shown again.
          </p>
          <ul className="recovery-codes pv-selectable" aria-label="Your recovery codes">
            {codes.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
          <div className="button-row">
            <Button
              icon={<Copy size={14} />}
              onClick={() =>
                void navigator.clipboard.writeText(text()).then(
                  () => notify({ tone: "success", title: "Codes copied" }),
                  () => notify({ tone: "error", title: "Couldn't copy", description: "Select the codes and copy them, or save them as a file." }),
                )
              }
            >
              Copy
            </Button>
            <Button icon={<Download size={14} />} onClick={save}>
              Save as file
            </Button>
            <Button variant="ghost" onClick={() => create.reset()}>
              I've saved them
            </Button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (password) create.mutate();
          }}
        >
          <p className={remaining ? "muted" : "callout callout--warning"}>
            {remaining ? `${remaining} unused code${remaining === 1 ? "" : "s"} left. Making new ones cancels them.` : "You have no recovery codes. Without them, a forgotten password can't be reset."}
          </p>
          <div className="field">
            <label className="field__label" htmlFor={passwordId}>
              Your password, to make codes
            </label>
            <input id={passwordId} className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {create.isError && (
            <p className="auth__error" role="alert">
              {create.error.message}
            </p>
          )}
          <Button type="submit" icon={<KeyRound size={14} />} disabled={!password || create.isPending}>
            {create.isPending ? "Making codes…" : remaining ? "Replace codes" : "Make recovery codes"}
          </Button>
        </form>
      )}
    </div>
  );
}
