import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, LogOut, Monitor, Smartphone } from "lucide-react";
import { API_PATHS, SessionListResponseSchema, type SessionSummary } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { ApiError } from "../../services/api";
import { notify } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { AuthDialog, type AuthMode } from "./AuthDialog";
import { PasswordPanel, RecoveryPanel } from "./Security";

const SESSIONS_KEY = ["auth", "sessions"] as const;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const formatDate = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : "never");

export function AccountSettings() {
  const { status, user, restoreError } = useSession();
  const [auth, setAuth] = useState<AuthMode | null>(null);

  if (status === "restoring") return <Spinner label="Restoring session" />;

  if (status === "signed_out" || !user) {
    return (
      <section>
        <h2 className="settings__title">Account</h2>
        <p className="settings__lede">
          You are using PexVeth without an account. Local chats, projects and models stay on this device. Sign in to
          use cloud providers through PexVeth, sync settings, and manage your devices.
        </p>
        {restoreError && (
          <p className="callout callout--warning" role="status">
            Your saved session could not be restored: {restoreError}
          </p>
        )}
        <div className="button-row">
          <Button variant="primary" onClick={() => setAuth("sign_in")}>
            Sign in
          </Button>
          <Button onClick={() => setAuth("register")}>Create account</Button>
        </div>
        <AuthDialog open={auth !== null} mode={auth ?? "sign_in"} onClose={() => setAuth(null)} />
      </section>
    );
  }

  return (
    <section>
      <h2 className="settings__title">Account</h2>
      <dl className="kv pv-selectable">
        <dt>Name</dt>
        <dd>{user.displayName ?? <span className="muted">Not set</span>}</dd>
        <dt>Email</dt>
        <dd>{user.email}</dd>
        <dt>Member since</dt>
        <dd>{formatDate(user.createdAt)}</dd>
      </dl>
      <div className="button-row">
        <Button
          icon={<LogOut size={14} strokeWidth={1.75} />}
          onClick={() => void sessionActions.signOut().then(() => notify({ tone: "info", title: "Signed out" }))}
        >
          Sign out
        </Button>
      </div>
      <PasswordPanel />
      <RecoveryPanel email={user.email} />
      <SessionsPanel />
    </section>
  );
}

function SessionsPanel() {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: async () =>
      SessionListResponseSchema.parse(await sessionActions.request(API_PATHS.authSessions)).sessions,
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      sessionActions.request<void>(API_PATHS.authSession.replace(":sessionId", encodeURIComponent(id)), { method: "DELETE" }),
    onSuccess: () => {
      notify({ tone: "success", title: "Device signed out" });
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
    onError: (err) => notify({ tone: "error", title: "Could not sign out that device", description: messageOf(err) }),
  });

  return (
    <div className="panel">
      <h3 className="panel__title">Signed-in devices</h3>
      <p className="panel__hint">Sign out any device you do not recognise. It loses access immediately.</p>
      {sessions.isPending ? (
        <Spinner label="Loading devices" />
      ) : sessions.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load devices: {messageOf(sessions.error)}{" "}
          <Button size="sm" variant="ghost" onClick={() => void sessions.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <ul className="device-list">
          {sessions.data.map((s) => (
            <DeviceRow key={s.id} session={s} busy={revoke.isPending && revoke.variables === s.id} onRevoke={() => revoke.mutate(s.id)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function DeviceRow({ session, busy, onRevoke }: { session: SessionSummary; busy: boolean; onRevoke: () => void }) {
  const Icon = session.device?.platform === "android" ? Smartphone : session.device?.platform === "web" ? Monitor : Laptop;
  return (
    <li className="device-list__item">
      <Icon size={18} strokeWidth={1.5} className="device-list__icon" aria-hidden />
      <div className="device-list__body">
        <p className="device-list__name">
          {session.device?.name ?? "Unknown device"}
          {session.current && <span className="badge">This device</span>}
        </p>
        <p className="device-list__meta">
          {session.device?.appVersion ? `v${session.device.appVersion} · ` : ""}
          Signed in {formatDate(session.createdAt)} · Last active {formatDate(session.lastSeenAt)}
        </p>
      </div>
      {!session.current && (
        <Button size="sm" variant="danger" disabled={busy} onClick={onRevoke}>
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      )}
    </li>
  );
}

function messageOf(err: unknown): string {
  return err instanceof ApiError || err instanceof Error ? err.message : "Unknown error";
}
