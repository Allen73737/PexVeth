import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Plus, Trash2, X } from "lucide-react";
import {
  API_PATHS,
  ApiKeyListResponseSchema,
  CreateApiKeyResponseSchema,
  UsageResponseSchema,
  type ApiKeySummary,
  type CreateApiKeyResponse,
} from "@pexveth/api-contracts";
import { Button, Dialog, EmptyState, IconButton, Spinner } from "@pexveth/shared-ui";
import { BACKEND_URL } from "../../services/backend";
import { notify } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { AliasesPanel } from "./Aliases";

const keys = { list: ["api-keys"] as const, usage: (days: number) => ["usage", days] as const };
const fmt = new Intl.NumberFormat();
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const when = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "Never");

export default function ApiHubWorkspace() {
  const status = useSession((s) => s.status);
  const [auth, setAuth] = useState(false);

  if (status === "restoring") {
    return (
      <div className="shell__loading">
        <Spinner label="Restoring session" />
      </div>
    );
  }
  if (status !== "signed_in") {
    return (
      <div className="chat-empty">
        <EmptyState
          icon={<KeyRound size={28} strokeWidth={1.5} />}
          title="Sign in to use the PexVeth API"
          actions={
            <Button variant="primary" onClick={() => setAuth(true)}>
              Sign in
            </Button>
          }
        >
          Create API keys for an OpenAI-compatible endpoint that routes to free, local and (if you allow it) paid models.
        </EmptyState>
        <AuthDialog open={auth} mode="sign_in" onClose={() => setAuth(false)} />
      </div>
    );
  }

  return (
    <div className="hub">
      <header className="hub__header">
        <h1 className="hub__title">API</h1>
        <p className="hub__lede">One OpenAI-compatible endpoint for every model PexVeth can reach. Keys are shown once and stored only as a digest.</p>
      </header>
      <Quickstart />
      <KeysPanel />
      <AliasesPanel />
      <UsagePanel />
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={done ? "Copied" : label}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </IconButton>
  );
}

function Quickstart() {
  const base = `${BACKEND_URL}/openai/v1`;
  const curl = `curl ${base}/chat/completions \\
  -H "Authorization: Bearer $PEXVETH_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"pexveth/auto","messages":[{"role":"user","content":"Hello"}]}'`;
  return (
    <section className="hub__panel" aria-labelledby="qs-title">
      <h2 id="qs-title" className="panel__title">
        Quickstart
      </h2>
      <p className="panel__hint">
        Point any OpenAI SDK at this base URL. Use <code>pexveth/auto</code> or a model id from <code>/models</code>.
      </p>
      <div className="hub__base">
        <code className="pv-selectable">{base}</code>
        <CopyButton text={base} label="Copy base URL" />
      </div>
      <div className="md-code">
        <div className="md-code__bar">
          <span>shell</span>
          <CopyButton text={curl} label="Copy example" />
        </div>
        <pre>
          <code className="pv-selectable">{curl}</code>
        </pre>
      </div>
    </section>
  );
}

function KeysPanel() {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: keys.list,
    queryFn: async () => ApiKeyListResponseSchema.parse(await sessionActions.request(API_PATHS.apiKeys)).apiKeys,
  });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreateApiKeyResponse | null>(null);

  const revoke = useMutation({
    mutationFn: (id: string) => sessionActions.request<void>(API_PATHS.apiKey.replace(":keyId", encodeURIComponent(id)), { method: "DELETE" }),
    onSuccess: () => {
      notify({ tone: "success", title: "Key revoked", description: "Requests using it now fail." });
      void queryClient.invalidateQueries({ queryKey: keys.list });
    },
    onError: (err) => notify({ tone: "error", title: "Could not revoke the key", description: err.message }),
  });

  return (
    <section className="hub__panel" aria-labelledby="keys-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="keys-title" className="panel__title">
            API keys
          </h2>
          <p className="panel__hint">Keys can be limited to specific models. Paid models are off unless you allow them per key.</p>
        </div>
        <Button variant="primary" icon={<Plus size={14} strokeWidth={2} />} onClick={() => setCreating(true)}>
          New key
        </Button>
      </div>
      {list.isPending ? (
        <Spinner label="Loading keys" />
      ) : list.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load keys: {list.error.message}
        </div>
      ) : list.data.length === 0 ? (
        <p className="muted">No keys yet.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Key</th>
              <th scope="col">Access</th>
              <th scope="col">Last used</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((k) => (
              <KeyRow key={k.id} apiKey={k} busy={revoke.isPending && revoke.variables === k.id} onRevoke={() => revoke.mutate(k.id)} />
            ))}
          </tbody>
        </table>
      )}
      <CreateKeyDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(r) => {
          setCreating(false);
          setCreated(r);
          void queryClient.invalidateQueries({ queryKey: keys.list });
        }}
      />
      <Dialog open={created !== null} onClose={() => setCreated(null)} label="Your new API key">
        {created && (
          <div className="auth">
            <h2 className="auth__title">Copy your key now</h2>
            <p className="auth__subtitle">This is the only time it is shown. Store it in a secret manager or environment variable.</p>
            <div className="hub__secret">
              <code className="pv-selectable">{created.key}</code>
              <CopyButton text={created.key} label="Copy key" />
            </div>
            <Button variant="primary" className="auth__submit" onClick={() => setCreated(null)}>
              I have saved it
            </Button>
          </div>
        )}
      </Dialog>
    </section>
  );
}

function KeyRow({ apiKey, busy, onRevoke }: { apiKey: ApiKeySummary; busy: boolean; onRevoke: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const expired = apiKey.expiresAt !== null && new Date(apiKey.expiresAt) <= new Date();
  const state = apiKey.revokedAt ? "Revoked" : expired ? "Expired" : "Active";
  return (
    <tr data-inactive={state !== "Active" || undefined}>
      <td>{apiKey.name}</td>
      <td>
        <code>{apiKey.prefix}…</code>
      </td>
      <td>
        {apiKey.allowedModels ? `${apiKey.allowedModels.length} model${apiKey.allowedModels.length === 1 ? "" : "s"}` : "All models"}
        {apiKey.allowPaid ? " · paid allowed" : " · free/local only"}
      </td>
      <td>{when(apiKey.lastUsedAt)}</td>
      <td>
        <span className={state === "Active" ? "badge" : "badge badge--warn"}>{state}</span>
      </td>
      <td className="table__actions">
        {state === "Active" &&
          (confirm ? (
            <>
              <Button size="sm" variant="danger" disabled={busy} onClick={onRevoke}>
                {busy ? "Revoking…" : "Revoke"}
              </Button>
              <IconButton label="Cancel" onClick={() => setConfirm(false)}>
                <X size={14} />
              </IconButton>
            </>
          ) : (
            <IconButton label={`Revoke ${apiKey.name}`} onClick={() => setConfirm(true)}>
              <Trash2 size={14} />
            </IconButton>
          ))}
      </td>
    </tr>
  );
}

function CreateKeyDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (r: CreateApiKeyResponse) => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Create API key">
      {open && <CreateKeyForm onClose={onClose} onCreated={onCreated} />}
    </Dialog>
  );
}

function CreateKeyForm({ onClose, onCreated }: { onClose: () => void; onCreated: (r: CreateApiKeyResponse) => void }) {
  const [name, setName] = useState("");
  const [allowPaid, setAllowPaid] = useState(false);
  const [expires, setExpires] = useState<"never" | "30" | "90" | "365">("90");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: async () =>
      CreateApiKeyResponseSchema.parse(
        await sessionActions.request(API_PATHS.apiKeys, {
          method: "POST",
          body: { name: name.trim(), allowPaid, expiresInDays: expires === "never" ? null : Number(expires) },
        }),
      ),
    onSuccess: onCreated,
    onError: (err) => setError(err.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };
  return (
    <form className="auth" onSubmit={submit}>
      <header className="auth__header">
        <h2 className="auth__title">New API key</h2>
        <IconButton label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div className="field">
        <label className="field__label" htmlFor="key-name">
          Name
        </label>
        <input id="key-name" className="input" autoFocus maxLength={80} placeholder="e.g. Local scripts" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="key-expiry">
          Expires
        </label>
        <select id="key-expiry" className="input" value={expires} onChange={(e) => setExpires(e.target.value as typeof expires)}>
          <option value="30">In 30 days</option>
          <option value="90">In 90 days</option>
          <option value="365">In 1 year</option>
          <option value="never">Never</option>
        </select>
      </div>
      <label className="check">
        <input type="checkbox" checked={allowPaid} onChange={(e) => setAllowPaid(e.target.checked)} />
        <span>
          Allow paid models
          <small>Off: this key can only use free and local models, even with pexveth/auto.</small>
        </span>
      </label>
      {error && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" className="auth__submit" disabled={!name.trim() || create.isPending}>
        {create.isPending ? "Creating…" : "Create key"}
      </Button>
    </form>
  );
}

function UsagePanel() {
  const [days, setDays] = useState(7);
  const usage = useQuery({
    queryKey: keys.usage(days),
    queryFn: async () => UsageResponseSchema.parse(await sessionActions.request(`${API_PATHS.usage}?days=${days}`)),
  });
  return (
    <section className="hub__panel" aria-labelledby="usage-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="usage-title" className="panel__title">
            Usage
          </h2>
          <p className="panel__hint">Token counts are exactly what providers reported. Requests without reported usage are counted separately, never estimated.</p>
        </div>
        <select className="input input--sm hub__range" aria-label="Time range" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={1}>Last 24 hours</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
        </select>
      </div>
      {usage.isPending ? (
        <Spinner label="Loading usage" />
      ) : usage.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load usage: {usage.error.message}
        </div>
      ) : usage.data.totals.requests === 0 ? (
        <p className="muted">No API requests in this period.</p>
      ) : (
        <>
          <dl className="hub__totals">
            <div>
              <dt>Requests</dt>
              <dd>{fmt.format(usage.data.totals.requests)}</dd>
            </div>
            <div>
              <dt>Errors</dt>
              <dd>{fmt.format(usage.data.totals.errors)}</dd>
            </div>
            <div>
              <dt>Input tokens</dt>
              <dd>{fmt.format(usage.data.totals.inputTokens)}</dd>
            </div>
            <div>
              <dt>Output tokens</dt>
              <dd>{fmt.format(usage.data.totals.outputTokens)}</dd>
            </div>
          </dl>
          {usage.data.totals.requestsWithoutUsage > 0 && (
            <p className="panel__hint">{fmt.format(usage.data.totals.requestsWithoutUsage)} successful requests had no token usage reported by the provider.</p>
          )}
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Requests</th>
                <th scope="col">Errors</th>
                <th scope="col">Input</th>
                <th scope="col">Output</th>
              </tr>
            </thead>
            <tbody>
              {usage.data.byModel.map((m) => (
                <tr key={m.model}>
                  <td>
                    <code>{m.model}</code>
                  </td>
                  <td>{fmt.format(m.requests)}</td>
                  <td>{fmt.format(m.errors)}</td>
                  <td>{fmt.format(m.inputTokens)}</td>
                  <td>{fmt.format(m.outputTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
