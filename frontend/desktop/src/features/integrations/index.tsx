import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cable, Cloud, Cpu, KeyRound, RefreshCw, Server, Settings2, Waypoints } from "lucide-react";
import { API_PATHS, ApiKeyListResponseSchema, ProviderListResponseSchema, RouterMetricsResponseSchema, type ProviderSummary } from "@pexveth/api-contracts";
import { Button, EmptyState, Spinner, StatusDot } from "@pexveth/shared-ui";
import { useBackendHealth } from "../../hooks/useStatus";
import { BACKEND_URL } from "../../services/backend";
import { getEngineStatus, isNative } from "../../services/native";
import { useLayout } from "../../stores/layout";
import { sessionActions, useSession } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { Accounts } from "./Accounts";
import { AgentBrowser } from "./AgentBrowser";

/** Every connection PexVeth supports, so the page shows what is set up and what could be. */
const CATALOG: { id: string; name: string; kind: "cloud" | "local"; blurb: string; setup: string }[] = [
  { id: "groq", name: "Groq", kind: "cloud", blurb: "Very fast open models with a free tier.", setup: "Add a key in Settings → Providers." },
  { id: "openrouter", name: "OpenRouter", kind: "cloud", blurb: "Hundreds of models; free ones are labelled.", setup: "Add a key in Settings → Providers." },
  { id: "nvidia", name: "NVIDIA NIM", kind: "cloud", blurb: "Hosted NVIDIA models with developer credits.", setup: "Add a key in Settings → Providers." },
  { id: "cloudflare", name: "Cloudflare Workers AI", kind: "cloud", blurb: "Models on Cloudflare's network.", setup: "Add the account ID and token in Settings → Providers." },
  { id: "openai_compatible", name: "Custom endpoint", kind: "cloud", blurb: "Any OpenAI-compatible server: vLLM, llama.cpp, a gateway.", setup: "Add the base URL in Settings → Providers." },
  { id: "ollama", name: "Ollama", kind: "local", blurb: "Run open models privately on this PC.", setup: "Install Ollama and start it; PexVeth finds it automatically." },
  { id: "lmstudio", name: "LM Studio", kind: "local", blurb: "Desktop app for local models.", setup: "Start LM Studio's local server; PexVeth finds it automatically." },
];

const providersKey = ["providers"] as const;

export default function IntegrationsWorkspace() {
  const status = useSession((s) => s.status);
  const [auth, setAuth] = useState(false);
  if (status === "restoring") {
    return (
      <div className="chat-empty">
        <Spinner label="Restoring session" />
      </div>
    );
  }
  if (status !== "signed_in") {
    return (
      <div className="chat-empty">
        <EmptyState
          icon={<Cable size={28} strokeWidth={1.5} />}
          title="Sign in to see your connections"
          actions={
            <Button variant="primary" onClick={() => setAuth(true)}>
              Sign in
            </Button>
          }
        >
          See every model provider, local runtime and API connection PexVeth uses, and whether each one is working.
        </EmptyState>
        <AuthDialog open={auth} mode="sign_in" onClose={() => setAuth(false)} />
      </div>
    );
  }
  return <Dashboard />;
}

function Dashboard() {
  const queryClient = useQueryClient();
  const openSettings = useLayout((s) => s.openSettings);
  const go = useLayout((s) => s.setActiveWorkspace);
  const providers = useQuery({
    queryKey: providersKey,
    queryFn: async () => ProviderListResponseSchema.parse(await sessionActions.request(API_PATHS.providers)).providers,
  });
  const keys = useQuery({
    queryKey: ["api-keys"],
    queryFn: async () => ApiKeyListResponseSchema.parse(await sessionActions.request(API_PATHS.apiKeys)).apiKeys,
  });
  const health = useBackendHealth();
  const engine = useQuery({ queryKey: ["native", "engine"], queryFn: getEngineStatus, enabled: isNative(), refetchInterval: 10_000 });
  const routerMetrics = useQuery({
    queryKey: ["router", "metrics"],
    queryFn: async () => RouterMetricsResponseSchema.parse(await sessionActions.request(API_PATHS.routerMetrics)).metrics,
    refetchInterval: 15_000,
  });
  const [checking, setChecking] = useState(false);

  const recheck = async () => {
    setChecking(true);
    try {
      const fresh = ProviderListResponseSchema.parse(await sessionActions.request(`${API_PATHS.providers}?refresh=true`)).providers;
      queryClient.setQueryData(providersKey, fresh);
    } finally {
      setChecking(false);
    }
  };

  const byId = new Map<string, ProviderSummary>((providers.data ?? []).map((p) => [p.id, p]));
  const connected = (providers.data ?? []).filter((p) => p.status === "ok");
  const models = connected.reduce((n, p) => n + p.modelCount, 0);
  const activeKeys = (keys.data ?? []).filter((k) => !k.revokedAt && (!k.expiresAt || new Date(k.expiresAt) > new Date())).length;

  return (
    <div className="hub integrations">
      <header className="projects__head">
        <div>
          <p className="page__eyebrow">Integrations</p>
          <h1 className="hub__title">Connections</h1>
          <p className="hub__lede">Live status of everything PexVeth talks to. Nothing here is simulated: each card reflects a real check.</p>
        </div>
        <Button icon={<RefreshCw size={15} strokeWidth={1.75} />} disabled={checking} onClick={() => void recheck()}>
          {checking ? "Checking…" : "Check all again"}
        </Button>
      </header>

      <Accounts />
      <AgentBrowser />

      <dl className="stat-row">
        <div className="stat">
          <dt>Connected providers</dt>
          <dd>{providers.isPending ? "…" : connected.length}</dd>
        </div>
        <div className="stat">
          <dt>Models available</dt>
          <dd>{providers.isPending ? "…" : models}</dd>
        </div>
        <div className="stat">
          <dt>Active API keys</dt>
          <dd>{keys.isPending ? "…" : activeKeys}</dd>
        </div>
        <div className="stat">
          <dt>Engine</dt>
          <dd className="stat__text">
            <StatusDot tone={health.isSuccess ? "ok" : health.isError ? "error" : "neutral"} label="" />
            {health.isSuccess ? `Online · DB ${health.data.database?.latencyMs ?? "–"} ms` : health.isError ? "Offline" : "Checking"}
          </dd>
        </div>
      </dl>

      {providers.isError && (
        <div className="callout callout--error" role="alert">
          Could not check providers: {providers.error.message}
        </div>
      )}

      {(["cloud", "local"] as const).map((kind) => (
        <section key={kind} className="integrations__section" aria-labelledby={`int-${kind}`}>
          <h2 id={`int-${kind}`} className="settings__subtitle integrations__heading">
            {kind === "cloud" ? <Cloud size={17} strokeWidth={1.6} aria-hidden /> : <Cpu size={17} strokeWidth={1.6} aria-hidden />}
            {kind === "cloud" ? "Cloud model providers" : "Local runtimes on this PC"}
          </h2>
          <ul className="project-grid">
            {CATALOG.filter((c) => c.kind === kind).map((c) => {
              const p = byId.get(c.id);
              const state = providers.isPending ? "checking" : !p ? "not_set_up" : p.status === "ok" ? (p.circuit === "open" ? "cooling" : "ok") : "error";
              return (
                <li key={c.id}>
                  <article className="project-card integration-card" data-state={state}>
                    <div className="skill-card__top">
                      <span className="project-card__icon" aria-hidden>
                        {c.name.slice(0, 1)}
                      </span>
                      <span className={`int-status int-status--${state}`}>
                        {state === "ok" ? "Connected" : state === "cooling" ? "Cooling down" : state === "error" ? "Unavailable" : state === "checking" ? "Checking…" : "Not set up"}
                      </span>
                    </div>
                    <h3 className="project-card__name">{p?.displayName ?? c.name}</h3>
                    <p className="project-card__desc">{c.blurb}</p>
                    <p className="integration-card__detail">
                      {state === "ok" || state === "cooling"
                        ? `${p!.modelCount} model${p!.modelCount === 1 ? "" : "s"}${p!.latencyMs != null ? ` · ${p!.latencyMs} ms` : ""}`
                        : state === "error"
                          ? (p?.message ?? "Not reachable")
                          : state === "not_set_up"
                            ? c.setup
                            : ""}
                    </p>
                    {kind === "cloud" && (
                      <div className="skill-card__foot">
                        <span />
                        <Button size="sm" icon={<Settings2 size={13} strokeWidth={1.75} />} onClick={() => openSettings("providers")}>
                          {state === "not_set_up" ? "Set up" : "Manage"}
                        </Button>
                      </div>
                    )}
                  </article>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <section className="integrations__section" aria-labelledby="int-pexveth">
        <h2 id="int-pexveth" className="settings__subtitle integrations__heading">
          <Server size={17} strokeWidth={1.6} aria-hidden /> PexVeth services
        </h2>
        <ul className="project-grid">
          <li>
            <article className="project-card integration-card">
              <div className="skill-card__top">
                <span className="project-card__icon" aria-hidden>
                  <Waypoints size={18} strokeWidth={1.6} />
                </span>
                <span className={`int-status int-status--${health.isSuccess ? "ok" : "error"}`}>{health.isSuccess ? "Running" : "Offline"}</span>
              </div>
              <h3 className="project-card__name">OpenAI-compatible API</h3>
              <p className="project-card__desc">Use your models from any OpenAI SDK, script or tool.</p>
              <p className="integration-card__detail">
                <code>{BACKEND_URL}/openai/v1</code> · {activeKeys} active key{activeKeys === 1 ? "" : "s"}
              </p>
              <div className="skill-card__foot">
                <span />
                <Button size="sm" icon={<KeyRound size={13} strokeWidth={1.75} />} onClick={() => go("api")}>
                  Keys and usage
                </Button>
              </div>
            </article>
          </li>
          <li>
            <article className="project-card integration-card">
              <div className="skill-card__top">
                <span className="project-card__icon" aria-hidden>
                  <Server size={18} strokeWidth={1.6} />
                </span>
                <span className={`int-status int-status--${!isNative() ? "not_set_up" : engine.data?.state === "running" || engine.data?.state === "external" ? "ok" : "error"}`}>
                  {!isNative() ? "Browser preview" : engine.data ? ({ running: "Running", external: "Running (dev)", unavailable: "Not bundled", stopped: "Stopped", failed: "Failed" } as const)[engine.data.state] : "Checking…"}
                </span>
              </div>
              <h3 className="project-card__name">Local engine</h3>
              <p className="project-card__desc">The PexVeth service that runs inside the desktop app and keeps your data on this PC.</p>
              <p className="integration-card__detail">
                {isNative() ? (engine.data?.message ?? `127.0.0.1:${engine.data?.port ?? 7410}`) : "In the browser preview, the development backend is used instead."}
              </p>
            </article>
          </li>
        </ul>
      </section>

      <section className="hub__panel" aria-labelledby="telemetry-title">
        <h2 id="telemetry-title" className="panel__title">
          Live router telemetry
        </h2>
        <p className="panel__hint">Real measured latency and reliability used by the adaptive router (`pexveth/auto` and `pexveth-fast`) since this engine started.</p>
        {!routerMetrics.data?.length ? (
          <p className="muted">No routed requests recorded yet in this session.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Requests</th>
                <th scope="col">Success rate</th>
                <th scope="col">Avg TTFT</th>
                <th scope="col">Avg latency</th>
              </tr>
            </thead>
            <tbody>
              {routerMetrics.data.map((m) => {
                const total = m.successes + m.failures;
                const rate = total ? `${Math.round((m.successes / total) * 100)}%` : "—";
                return (
                  <tr key={m.model}>
                    <td>
                      <code>{m.model}</code>
                    </td>
                    <td>{total}</td>
                    <td>{rate}</td>
                    <td>{m.avgTtftMs != null ? `${m.avgTtftMs} ms` : "—"}</td>
                    <td>{m.avgLatencyMs != null ? `${m.avgLatencyMs} ms` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
