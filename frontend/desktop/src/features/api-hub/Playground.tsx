import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Play, Zap } from "lucide-react";
import { API_PATHS, SMART_MODELS } from "@pexveth/api-contracts";
import { Button } from "@pexveth/shared-ui";
import { BACKEND_URL } from "../../services/backend";
import { chatKeys, listModels } from "../chat/api";

interface PlaygroundResult {
  id: string;
  prompt: string;
  model: string;
  resolvedModel: string | null;
  cache: string | null;
  latencyMs: number;
  tokens: string;
  text: string;
  reasoning?: string;
  error?: string;
}

/**
 * Interactive OpenAI-compatible Gateway Playground & Parallel Batch Runner.
 * Calls the real `/openai/v1/chat/completions` endpoint with a user-supplied API key.
 */
export function PlaygroundPanel() {
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState<string>("pexveth/auto");
  const [prompt, setPrompt] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [jsonMode, setJsonMode] = useState(false);
  const [useCache, setUseCache] = useState(true);
  const [effort, setEffort] = useState<"" | "low" | "medium" | "high">("");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<PlaygroundResult[]>([]);

  const callGateway = async (inputPrompt: string, index: number): Promise<PlaygroundResult> => {
    const started = performance.now();
    try {
      const res = await fetch(`${BACKEND_URL}${API_PATHS.gatewayChatCompletions}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey.trim()}`,
          ...(useCache ? { "x-pexveth-cache": "true" } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: inputPrompt }],
          ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
          ...(effort ? { reasoning_effort: effort } : {}),
        }),
      });
      const latencyMs = Math.round(performance.now() - started);
      const resolvedModel = res.headers.get("x-pexveth-model");
      const cache = res.headers.get("x-pexveth-cache");
      const data = (await res.json().catch(() => null)) as {
        model?: string;
        choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        return {
          id: `run_${index}`,
          prompt: inputPrompt,
          model,
          resolvedModel,
          cache,
          latencyMs,
          tokens: "-",
          text: "",
          error: data?.error?.message ?? `HTTP ${res.status}`,
        };
      }
      const msg = data?.choices?.[0]?.message;
      const tokens = data?.usage?.total_tokens != null ? `${data.usage.prompt_tokens ?? 0} in / ${data.usage.completion_tokens ?? 0} out` : "n/a";
      return {
        id: `run_${index}`,
        prompt: inputPrompt,
        model,
        resolvedModel: resolvedModel || data?.model || null,
        cache,
        latencyMs,
        tokens,
        text: msg?.content ?? "",
        ...(msg?.reasoning_content ? { reasoning: msg.reasoning_content } : {}),
      };
    } catch (err) {
      return {
        id: `run_${index}`,
        prompt: inputPrompt,
        model,
        resolvedModel: null,
        cache: null,
        latencyMs: Math.round(performance.now() - started),
        tokens: "-",
        text: "",
        error: err instanceof Error ? err.message : "Request failed",
      };
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim() || !prompt.trim() || running) return;
    setRunning(true);
    try {
      const inputs = batchMode
        ? prompt
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 6)
        : [prompt.trim()];
      const out = await Promise.all(inputs.map((item, i) => callGateway(item, i)));
      setResults(out);
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="hub__panel" aria-labelledby="pg-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="pg-title" className="panel__title">
            Gateway Playground &amp; Batch Runner
          </h2>
          <p className="panel__hint">
            Test smart routing profiles, JSON mode, reasoning effort, response caching, or run up to 6 prompts in parallel against{" "}
            <code>{API_PATHS.gatewayChatCompletions}</code>.
          </p>
        </div>
      </div>

      <form className="pg__form" onSubmit={(e) => void submit(e)}>
        <div className="pg__row">
          <div className="field">
            <label className="field__label" htmlFor="pg-key">
              API key
            </label>
            <input
              id="pg-key"
              type="password"
              className="input input--sm"
              placeholder="pv_live_…"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="pg-model">
              Model / smart profile
            </label>
            <select id="pg-model" className="input input--sm" value={model} onChange={(e) => setModel(e.target.value)}>
              {SMART_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              {models.data?.map((m) => (
                <option key={m.ref} value={m.ref}>
                  {m.ref}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="pg-effort">
              Reasoning effort
            </label>
            <select id="pg-effort" className="input input--sm" value={effort} onChange={(e) => setEffort(e.target.value as typeof effort)}>
              <option value="">Default</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </div>
        </div>

        <div className="pg__toggles">
          <label className="mcp__toggle">
            <input type="checkbox" checked={batchMode} onChange={(e) => setBatchMode(e.target.checked)} />
            Parallel batch (1 prompt per line, max 6)
          </label>
          <label className="mcp__toggle">
            <input type="checkbox" checked={jsonMode} onChange={(e) => setJsonMode(e.target.checked)} />
            JSON mode (<code>response_format</code>)
          </label>
          <label className="mcp__toggle">
            <input type="checkbox" checked={useCache} onChange={(e) => setUseCache(e.target.checked)} />
            Response cache (<code>x-pexveth-cache</code>)
          </label>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="pg-prompt">
            {batchMode ? "Prompts (one per line)" : "Prompt"}
          </label>
          <textarea
            id="pg-prompt"
            className="input input--area"
            rows={batchMode ? 4 : 3}
            placeholder={batchMode ? "Summarize Rust ownership\nList 3 TypeScript tips\nExplain PGlite" : "Ask anything or request JSON…"}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </div>

        <div className="button-row">
          <Button type="submit" variant="primary" size="sm" icon={batchMode ? <Zap size={13} /> : <Play size={13} />} disabled={!apiKey.trim() || !prompt.trim() || running}>
            {running ? "Running…" : batchMode ? "Run batch in parallel" : "Send request"}
          </Button>
        </div>
      </form>

      {results.length > 0 && (
        <div className="pg__results">
          {results.map((r) => (
            <div key={r.id} className="pg__result">
              <div className="pg__result-meta">
                <strong>{r.resolvedModel ?? r.model}</strong>
                <span>{r.latencyMs} ms</span>
                <span>{r.tokens}</span>
                {r.cache && <span className="badge">{r.cache === "HIT" ? "Cache HIT" : "Cache MISS"}</span>}
              </div>
              {batchMode && <p className="pg__result-prompt muted">{r.prompt}</p>}
              {r.error ? (
                <p className="callout callout--error">{r.error}</p>
              ) : (
                <>
                  {r.reasoning && (
                    <details className="msg__thinking">
                      <summary className="msg__thinking-summary">Reasoning</summary>
                      <pre className="msg__thinking-body pv-selectable">{r.reasoning}</pre>
                    </details>
                  )}
                  <pre className="pg__result-body pv-selectable">{r.text}</pre>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
