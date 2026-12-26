import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CircleDot, Mail, Plus, Trash2, X } from "lucide-react";
import { API_PATHS, ConnectionListResponseSchema, ConnectionResponseSchema, type Connection } from "@pexveth/api-contracts";
import { Button, Dialog, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

const KEY = ["connections"];

/** Providers that accept an app password. Outlook.com accounts don't any more. */
const PROVIDERS = [
  { id: "gmail", name: "Gmail", imap: "imap.gmail.com", smtp: "smtp.gmail.com", port: 465, help: "Turn on 2-Step Verification in your Google account, then make an app password at myaccount.google.com/apppasswords." },
  { id: "icloud", name: "iCloud", imap: "imap.mail.me.com", smtp: "smtp.mail.me.com", port: 587, help: "Make an app-specific password at account.apple.com, under Sign-In and Security." },
  { id: "yahoo", name: "Yahoo", imap: "imap.mail.yahoo.com", smtp: "smtp.mail.yahoo.com", port: 465, help: "Make an app password in your Yahoo account, under Security." },
  { id: "zoho", name: "Zoho", imap: "imap.zoho.com", smtp: "smtp.zoho.com", port: 465, help: "Turn on IMAP in Zoho Mail, then make an app password in your Zoho account, under Security." },
  { id: "other", name: "Another provider", imap: "", smtp: "", port: 465, help: "Your provider's help pages list its IMAP and SMTP servers. Use an app password if it offers one." },
];

/** What each kind of account is called, and what to do next once it is connected. */
const KINDS: Record<Connection["kind"], { add: string; icon: typeof Mail; next: string }> = {
  email: { add: "Add email", icon: Mail, next: "Now tick Email on an agent." },
  calendar: { add: "Add calendar", icon: CalendarDays, next: "Now tick Calendar on an agent." },
  github: { add: "Add GitHub", icon: CircleDot, next: "In Studio, Agents side by side can now start from an issue and open pull requests." },
};

/** Accounts: email and calendars that agents may use when the user gives them that tool. */
export function Accounts() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: KEY, queryFn: async () => ConnectionListResponseSchema.parse(await sessionActions.request(API_PATHS.connections)) });
  const [adding, setAdding] = useState<Connection["kind"] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const remove = useMutation({
    mutationFn: (id: string) => sessionActions.request<void>(API_PATHS.connection.replace(":connectionId", encodeURIComponent(id)), { method: "DELETE" }),
    onSuccess: () => (setConfirm(null), refresh()),
    onError: (err) => notify({ tone: "error", title: "Could not disconnect it", description: err.message }),
  });

  return (
    <section className="hub__panel" aria-labelledby="accounts-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="accounts-title" className="panel__title">
            Accounts
          </h2>
          <p className="panel__hint">
            Give an agent the Email or Calendar tool and it can read these. What it reads goes to the AI model it uses. Every email it writes waits for your approval before it is sent. GitHub lets Studio start from an issue and open a pull request when you say so.
          </p>
        </div>
        {list.data?.available && (
          <div className="button-row">
            <Button icon={<Plus size={14} />} onClick={() => setAdding("email")}>
              Add email
            </Button>
            <Button icon={<Plus size={14} />} onClick={() => setAdding("calendar")}>
              Add calendar
            </Button>
            {!list.data.connections.some((c) => c.kind === "github") && (
              <Button icon={<Plus size={14} />} onClick={() => setAdding("github")}>
                Add GitHub
              </Button>
            )}
          </div>
        )}
      </div>
      {list.isPending ? (
        <Spinner label="Loading accounts" />
      ) : list.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load accounts: {list.error.message}
        </div>
      ) : !list.data.available ? (
        <p className="muted">Accounts can only be connected in the PexVeth desktop app.</p>
      ) : list.data.connections.length === 0 ? (
        <p className="muted">Nothing connected yet.</p>
      ) : (
        <ul className="agent-upcoming" aria-label="Connected accounts">
          {list.data.connections.map((c) => {
            const Icon = KINDS[c.kind].icon;
            return (
            <li key={c.id}>
              <Icon size={15} aria-hidden />
              <span>
                {c.name} <span className="muted">{c.detail}</span>
              </span>
              {confirm === c.id ? (
                <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(c.id)}>
                  Disconnect {c.name}
                </Button>
              ) : (
                <IconButton label={`Disconnect ${c.name}`} onClick={() => setConfirm(c.id)}>
                  <Trash2 size={14} />
                </IconButton>
              )}
            </li>
            );
          })}
        </ul>
      )}
      <Dialog open={adding !== null} onClose={() => setAdding(null)} label={adding ? KINDS[adding].add : "Add account"}>
        {adding && (
          <AddAccount
            kind={adding}
            onClose={() => setAdding(null)}
            onDone={(c) => {
              setAdding(null);
              notify({ tone: "success", title: `${c.name} is connected`, description: KINDS[c.kind].next });
              void refresh();
            }}
          />
        )}
      </Dialog>
    </section>
  );
}

function AddAccount({ kind, onClose, onDone }: { kind: Connection["kind"]; onClose: () => void; onDone: (c: Connection) => void }) {
  const [provider, setProvider] = useState(PROVIDERS[0]!);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [secret, setSecret] = useState("");
  const [servers, setServers] = useState({ imap: "", smtp: "" });
  const other = provider.id === "other";
  const save = useMutation({
    mutationFn: async () => {
      // Google shows app passwords in groups of four; the spaces are not part of them.
      const password = provider.id === "gmail" ? secret.replace(/\s/g, "") : secret;
      const body =
        kind === "github"
          ? { kind, token: secret.trim() }
          : kind === "calendar"
          ? { kind, name: name.trim(), url: secret.trim() }
          : { kind, name: name.trim(), email: email.trim(), password, imapHost: other ? servers.imap.trim() : provider.imap, smtpHost: other ? servers.smtp.trim() : provider.smtp, smtpPort: provider.port };
      return ConnectionResponseSchema.parse(await sessionActions.request(API_PATHS.connections, { method: "POST", body })).connection;
    },
    onSuccess: onDone,
  });
  const ready = (kind === "github" || name.trim()) && secret.trim() && (kind !== "email" || (email.trim() && (!other || (servers.imap.trim() && servers.smtp.trim()))));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !save.isPending) save.mutate();
  };
  const text = (id: string, label: string, value: string, onChange: (v: string) => void, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="input" autoComplete="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} {...extra} />
    </div>
  );
  return (
    <form className="auth" onSubmit={submit}>
      <header className="auth__header">
        <h2 className="auth__title">{KINDS[kind].add}</h2>
        <IconButton label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      {kind === "email" ? (
        <>
          <div className="field">
            <label className="field__label" htmlFor="account-provider">
              Provider
            </label>
            <select id="account-provider" className="input" value={provider.id} onChange={(e) => setProvider(PROVIDERS.find((p) => p.id === e.target.value)!)}>
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {text("account-name", "Your name, as others see it", name, setName, { maxLength: 80 })}
          {text("account-email", "Email address", email, setEmail, { type: "email" })}
          {text("account-password", "App password", secret, setSecret, { type: "password" })}
          <small className="field__hint">{provider.help} Outlook.com and Hotmail no longer accept app passwords, so they can't be connected yet.</small>
          {other && text("account-imap", "Incoming server (IMAP, port 993)", servers.imap, (imap) => setServers({ ...servers, imap }), { placeholder: "imap.example.com" })}
          {other && text("account-smtp", "Outgoing server (SMTP, port 465)", servers.smtp, (smtp) => setServers({ ...servers, smtp }), { placeholder: "smtp.example.com" })}
        </>
      ) : kind === "github" ? (
        <>
          {text("account-token", "Access token", secret, setSecret, { type: "password", placeholder: "github_pat_…" })}
          <small className="field__hint">
            On GitHub: Settings, Developer settings, Personal access tokens, Fine-grained tokens. Choose only the repositories you want, and allow Issues (read), Contents (read and write) and Pull requests (read and write). Pushing uses the Git sign-in this PC already has.
          </small>
        </>
      ) : (
        <>
          {text("account-name", "Name", name, setName, { maxLength: 80, placeholder: "Work" })}
          {text("account-url", "Private iCal address", secret, setSecret, { type: "password", placeholder: "https://…/basic.ics" })}
          <small className="field__hint">
            In Google Calendar: Settings, choose the calendar, then copy “Secret address in iCal format”. Outlook and iCloud offer a link when you publish or share a calendar. Agents can read events, not change them.
          </small>
        </>
      )}
      {save.isError && (
        <p className="auth__error" role="alert">
          {save.error.message}
        </p>
      )}
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={!ready || save.isPending}>
          {save.isPending ? "Checking…" : "Connect"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <p className="muted">It is checked first, then encrypted on this PC. PexVeth never shows it again.</p>
    </form>
  );
}
