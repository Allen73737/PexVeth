import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Button, StatusDot } from "@pexveth/shared-ui";
import {
  deleteProviderKey,
  getEngineStatus,
  getProviderKeyStatus,
  restartEngine,
  setProviderKey,
  type EngineStatus,
  type NativeError,
  type ProviderField,
} from "../../services/native";
import { notify } from "../../stores/notifications";

interface ProviderForm {
  id: string;
  name: string;
  signup: string;
  note: string;
  fields: { field: ProviderField; label: string; secret: boolean; placeholder: string }[];
}

/** Providers the local engine can use, in the order free tiers are most generous. */
const PROVIDERS: ProviderForm[] = [
  {
    id: "groq",
    name: "Groq",
    signup: "console.groq.com/keys",
    note: "Fast, with a free tier.",
    fields: [{ field: "groq", label: "API key", secret: true, placeholder: "gsk_…" }],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    signup: "openrouter.ai/keys",
    note: "Many models; free ones are marked free, paid ones stay off unless you allow them.",
    fields: [{ field: "openrouter", label: "API key", secret: true, placeholder: "sk-or-…" }],
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    signup: "build.nvidia.com",
    note: "Free developer credits.",
    fields: [{ field: "nvidia", label: "API key", secret: true, placeholder: "nvapi-…" }],
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    signup: "dash.cloudflare.com",
    note: "Needs both the account ID and an API token with Workers AI access.",
    fields: [
      { field: "cloudflare_account_id", label: "Account ID", secret: false, placeholder: "32-character account ID" },
      { field: "cloudflare_api_token", label: "API token", secret: true, placeholder: "Token" },
    ],
  },
  {
    id: "brave",
    name: "Brave Search (for Research)",
    signup: "api-dashboard.search.brave.com",
    note: "Lets Research search the whole web. Without a search key, Research uses Wikipedia.",
    fields: [{ field: "brave_search", label: "API key", secret: true, placeholder: "Subscription token" }],
  },
  {
    id: "tavily",
    name: "Tavily (for Research)",
    signup: "app.tavily.com",
    note: "Another web search for Research, with a free monthly allowance. Brave is used if both are set.",
    fields: [{ field: "tavily", label: "API key", secret: true, placeholder: "tvly-…" }],
  },
  {
    id: "custom",
    name: "Custom OpenAI-compatible endpoint",
    signup: "",
    note: "vLLM, llama.cpp server, a company gateway, or any /v1/chat/completions endpoint. Models here count as paid unless the endpoint is on this PC.",
    fields: [
      { field: "custom_name", label: "Display name", secret: false, placeholder: "My endpoint" },
      { field: "custom_base_url", label: "Base URL", secret: false, placeholder: "https://example.com/v1" },
      { field: "custom_api_key", label: "API key", secret: true, placeholder: "Optional" },
      { field: "custom_image_model", label: "Image model", secret: false, placeholder: "Optional, e.g. gpt-image-1" },
    ],
  },
];

const keyStatusKey = ["native", "provider-keys"] as const;
export const engineStatusKey = ["native", "engine"] as const;

function engineLabel(status: EngineStatus | undefined): { tone: "ok" | "warning" | "error"; text: string } {
  switch (status?.state) {
    case "running":
      return { tone: "ok", text: "Local engine running" };
    case "external":
      return { tone: "ok", text: "Using a development engine already running on this PC" };
    case "unavailable":
      return { tone: "warning", text: status.message ?? "Local engine not included in this build" };
    case "failed":
      return { tone: "error", text: status.message ?? "Local engine failed" };
    default:
      return { tone: "warning", text: "Local engine stopped" };
  }
}

/** Desktop only: provider keys kept in Windows Credential Manager and handed to the local engine. */
export function ProviderKeys({ only }: { only?: string[] }) {
  const queryClient = useQueryClient();
  const keys = useQuery({ queryKey: keyStatusKey, queryFn: getProviderKeyStatus });
  const engine = useQuery({ queryKey: engineStatusKey, queryFn: getEngineStatus, refetchInterval: 10_000 });
  const [restarting, setRestarting] = useState(false);
  const label = engineLabel(engine.data);

  const applyChanges = async (message: string) => {
    setRestarting(true);
    try {
      const status = await restartEngine();
      queryClient.setQueryData(engineStatusKey, status);
      await queryClient.invalidateQueries({ queryKey: keyStatusKey });
      // The engine needs a moment to come back; refetching providers too early just shows it offline.
      await waitForEngine();
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
      await queryClient.invalidateQueries({ queryKey: ["models"] });
      await queryClient.invalidateQueries({ queryKey: ["backend", "health"] });
      notify({ tone: "success", title: message });
    } catch (err) {
      notify({ tone: "error", title: "Could not restart the local engine", description: (err as NativeError).message });
    } finally {
      setRestarting(false);
    }
  };

  return (
    <section className="provider-keys" aria-labelledby="provider-keys-title">
      <div className="provider-keys__head">
        <div>
          <h3 id="provider-keys-title" className="settings__subtitle">
            Provider keys
          </h3>
          <p className="muted">
            Stored in Windows Credential Manager and passed only to the PexVeth engine on this PC. This window can save
            or remove a key but can never read it back.
          </p>
        </div>
        <StatusDot tone={label.tone} label={label.text} />
      </div>
      <p className="provider-keys__engine">{restarting ? "Restarting the local engine…" : label.text}</p>
      {keys.isError ? (
        <div className="callout callout--error" role="alert">
          Could not read Credential Manager: {(keys.error as unknown as NativeError).message}
        </div>
      ) : (
        <div className="provider-keys__list">
          {PROVIDERS.filter((p) => !only || only.includes(p.id)).map((p) => (
            <ProviderCard
              key={p.id}
              provider={p}
              configured={keys.data}
              busy={restarting}
              onChanged={(message) => void applyChanges(message)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

async function waitForEngine() {
  const { fetchHealth } = await import("../../services/backend");
  for (let i = 0; i < 60; i += 1) {
    try {
      await fetchHealth();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function ProviderCard({
  provider,
  configured,
  busy,
  onChanged,
}: {
  provider: ProviderForm;
  configured: Record<ProviderField, boolean> | undefined;
  busy: boolean;
  onChanged: (message: string) => void;
}) {
  const baseId = useId();
  const [values, setValues] = useState<Partial<Record<ProviderField, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isConfigured = provider.fields.some((f) => configured?.[f.field]);
  const dirty = Object.values(values).some((v) => v && v.trim());

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      for (const f of provider.fields) {
        const v = values[f.field]?.trim();
        if (v) await setProviderKey(f.field, v);
      }
      setValues({});
      onChanged(`${provider.name} saved`);
    } catch (err) {
      setError((err as NativeError).message ?? String(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setError(null);
    setSaving(true);
    try {
      for (const f of provider.fields) await deleteProviderKey(f.field);
      onChanged(`${provider.name} removed`);
    } catch (err) {
      setError((err as NativeError).message ?? String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="provider-card" onSubmit={(e) => void save(e)} aria-label={provider.name}>
      <div className="provider-card__head">
        <KeyRound size={16} strokeWidth={1.5} aria-hidden />
        <h4 className="provider-card__name">{provider.name}</h4>
        {isConfigured && <span className="badge">Configured</span>}
      </div>
      <p className="provider-card__note">
        {provider.note}
        {provider.signup && <> Get a key at {provider.signup}.</>}
      </p>
      {provider.fields.map((f) => (
        <div className="field" key={f.field}>
          <label className="field__label" htmlFor={`${baseId}-${f.field}`}>
            {f.label}
            {configured?.[f.field] && <span className="field__optional">saved</span>}
          </label>
          <input
            id={`${baseId}-${f.field}`}
            className="input"
            type={f.secret ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            placeholder={configured?.[f.field] ? "Saved. Type to replace." : f.placeholder}
            value={values[f.field] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.field]: e.target.value }))}
          />
        </div>
      ))}
      {error && (
        <p className="field__hint field__hint--warn" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving || busy}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {isConfigured && (
          <Button size="sm" disabled={saving || busy} onClick={() => void remove()}>
            Remove
          </Button>
        )}
      </div>
    </form>
  );
}
