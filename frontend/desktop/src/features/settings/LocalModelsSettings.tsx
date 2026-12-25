import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, Download, Gauge, MessageSquare, Trash2, X } from "lucide-react";
import { API_PATHS, LocalModelsStateSchema, ModelBenchmarkSchema, type ModelBenchmark, type SuggestedModel } from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { chatKeys } from "../chat/api";
import { useChat } from "../chat/store";
import { formatBytes } from "./StorageSettings";

const KEY = ["local-models"];

const FIT: Record<SuggestedModel["fit"], { text: string; tone: string }> = {
  gpu: { text: "Fits your graphics card", tone: "local-models__fit--good" },
  cpu: { text: "Runs on the processor, slower", tone: "local-models__fit--ok" },
  too_big: { text: "Too big for this PC", tone: "local-models__fit--bad" },
};

const KIND: Record<SuggestedModel["kinds"][number], string> = {
  chat: "Chat",
  code: "Code",
  reasoning: "Thinks",
  vision: "Images",
  tools: "Tools",
  embedding: "Search",
};

/** Ollama models on this PC: what fits, download, speed test, use in chat, remove (D-031). */
export function LocalModelsSettings() {
  const queryClient = useQueryClient();
  const [custom, setCustom] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [speeds, setSpeeds] = useState<Record<string, ModelBenchmark>>({});
  const state = useQuery({
    queryKey: KEY,
    queryFn: async () => LocalModelsStateSchema.parse(await sessionActions.request(API_PATHS.localModels)),
    // Poll only while something is downloading.
    refetchInterval: (q) => (q.state.data?.pulls.some((p) => p.status !== "error") ? 1000 : false),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: chatKeys.models });
    return queryClient.invalidateQueries({ queryKey: KEY });
  };
  const call = (path: string) => async (name: string) => sessionActions.request(path, { method: "POST", body: { name } });
  const failed = (title: string) => (err: Error) => notify({ tone: "error", title, description: err.message });

  const pull = useMutation({ mutationFn: call(API_PATHS.localModelPull), onSuccess: refresh, onError: failed("Couldn't start the download") });
  const cancel = useMutation({ mutationFn: call(API_PATHS.localModelPullCancel), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: call(API_PATHS.localModelRemove),
    onSuccess: (_r, name) => {
      setConfirmRemove(null);
      notify({ tone: "success", title: `${name} removed` });
      return refresh();
    },
    onError: failed("Couldn't remove the model"),
  });
  const bench = useMutation({
    mutationFn: async (name: string) => ModelBenchmarkSchema.parse(await call(API_PATHS.localModelBenchmark)(name)),
    onSuccess: (r) => {
      setSpeeds((s) => ({ ...s, [r.name]: r }));
      return refresh();
    },
    onError: failed("Speed test failed"),
  });
  const switchChatTo = (name: string) => {
    useChat.getState().setModel(`ollama:${name}`);
    notify({ tone: "success", title: "Chat will use it", description: `New messages go to ${name} on this PC.` });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (custom.trim()) pull.mutate(custom.trim(), { onSuccess: () => setCustom("") });
  };

  if (state.isPending) return <Section><Spinner label="Looking for Ollama" /></Section>;
  if (state.isError) return <Section><p className="callout callout--error">{state.error.message}</p></Section>;
  const s = state.data;
  if (!s.available) return <Section><p className="muted">Managing local models works in the PexVeth desktop app.</p></Section>;

  const hw = s.hardware;
  const downloading = new Map(s.pulls.map((p) => [p.name, p]));

  return (
    <Section>
      <p className="muted">
        Models that run on this PC are free, work offline, and nothing you type leaves the PC. PexVeth uses them through Ollama.
      </p>
      <dl className="kv local-models__hw">
        <dt>Memory</dt>
        <dd>
          {formatBytes(hw.totalRamBytes)} ({formatBytes(hw.freeRamBytes)} free now)
        </dd>
        <dt>Graphics</dt>
        <dd>{hw.vramBytes ? `${hw.gpuName ?? "Graphics card"}, ${formatBytes(hw.vramBytes)}` : "No dedicated graphics memory found, so models run on the processor"}</dd>
        <dt>Processor</dt>
        <dd>{hw.cpuThreads} threads</dd>
      </dl>

      {!s.running ? (
        <div className="hub__panel">
          <h3 className="panel__title">Ollama isn't running</h3>
          <p className="muted">
            Install it from <a href="https://ollama.com/download" target="_blank" rel="noreferrer">ollama.com/download</a>, or in a terminal run{" "}
            <code className="pv-selectable">winget install Ollama.Ollama</code>. It starts with Windows after that. Then come back here.
          </p>
          <Button onClick={() => void refresh()}>Check again</Button>
        </div>
      ) : (
        <>
          <h3 className="panel__title">On this PC · Ollama {s.version}</h3>
          {s.installed.length === 0 ? (
            <p className="muted">No models yet. Pick one below.</p>
          ) : (
            <ul className="local-models__list" aria-label="Installed models">
              {s.installed.map((m) => {
                const speed = speeds[m.name];
                return (
                  <li key={m.name} className="local-models__row">
                    <div className="local-models__main">
                      <span className="local-models__name">{m.name}</span>
                      <small className="muted">
                        {[m.parameters, m.quantization, formatBytes(m.sizeBytes)].filter(Boolean).join(" · ")}
                        {m.loaded && ` · in memory${m.onGpu ? " on the graphics card" : ""}`}
                      </small>
                      <small className={FIT[m.fit].tone}>{FIT[m.fit].text}</small>
                      {speed && (
                        <small role="status">
                          {speed.tokensPerSecond} tokens a second{speed.loadSeconds != null && `, ${speed.loadSeconds}s to load`}
                          {speed.onGpu ? " (graphics card)" : " (processor)"}
                        </small>
                      )}
                    </div>
                    <div className="button-row">
                      <Button size="sm" icon={<Gauge size={13} />} disabled={bench.isPending} onClick={() => bench.mutate(m.name)}>
                        {bench.isPending && bench.variables === m.name ? "Testing…" : "Test speed"}
                      </Button>
                      <Button size="sm" icon={<MessageSquare size={13} />} onClick={() => switchChatTo(m.name)}>
                        Use in chat
                      </Button>
                      {confirmRemove === m.name ? (
                        <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(m.name)}>
                          Remove {formatBytes(m.sizeBytes)}
                        </Button>
                      ) : (
                        <IconButton label={`Remove ${m.name}`} onClick={() => setConfirmRemove(m.name)}>
                          <Trash2 size={14} strokeWidth={1.6} />
                        </IconButton>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {s.pulls.length > 0 && (
            <ul className="local-models__list" aria-label="Downloads">
              {s.pulls.map((p) => {
                const pct = p.totalBytes ? Math.floor((p.completedBytes / p.totalBytes) * 100) : null;
                return (
                  <li key={p.name} className="local-models__row">
                    <div className="local-models__main">
                      <span className="local-models__name">{p.name}</span>
                      {p.status === "error" ? (
                        <small className="auth__error">{p.error}</small>
                      ) : (
                        <>
                          <div className="storage__bar" role="progressbar" aria-label={`Downloading ${p.name}`} aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
                            <span style={{ width: `${pct ?? 2}%` }} />
                          </div>
                          <small className="muted">
                            {p.totalBytes ? `${formatBytes(p.completedBytes)} of ${formatBytes(p.totalBytes)} · ${pct}%` : p.status === "done" ? "Done" : "Getting ready…"}
                          </small>
                        </>
                      )}
                    </div>
                    <IconButton label={p.status === "error" ? `Dismiss ${p.name}` : `Stop downloading ${p.name}`} onClick={() => cancel.mutate(p.name)}>
                      <X size={14} strokeWidth={1.6} />
                    </IconButton>
                  </li>
                );
              })}
            </ul>
          )}

          <h3 className="panel__title local-models__gap">Get a model</h3>
          <ul className="local-models__grid" aria-label="Suggested models">
            {s.suggested.map((m) => (
              <li key={m.name} className="local-models__card">
                <div className="local-models__name">{m.label}</div>
                <small className="muted">{m.about}</small>
                <div className="local-models__tags">
                  {m.kinds.map((k) => (
                    <span key={k} className="chip">
                      {KIND[k]}
                    </span>
                  ))}
                </div>
                <small className={FIT[m.fit].tone}>
                  About {formatBytes(m.downloadBytes)} · {FIT[m.fit].text}
                </small>
                {m.installed ? (
                  <small className="muted">Installed</small>
                ) : (
                  <Button size="sm" icon={<Download size={13} />} disabled={downloading.has(m.name) || m.fit === "too_big"} onClick={() => pull.mutate(m.name)}>
                    {downloading.has(m.name) ? "Downloading…" : "Download"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form className="agent-change__row local-models__gap" onSubmit={submit}>
            <label className="sr-only" htmlFor="local-model-name">
              Any model from ollama.com/library
            </label>
            <input
              id="local-model-name"
              className="input"
              spellCheck={false}
              placeholder="Any model from ollama.com/library, such as mistral:7b"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
            <Button type="submit" icon={<Cpu size={14} />} disabled={!custom.trim() || pull.isPending}>
              Download
            </Button>
          </form>
        </>
      )}
    </Section>
  );
}

function Section({ children }: { children: ReactNode }) {
  return (
    <section>
      <h2 className="settings__title">Local models</h2>
      {children}
    </section>
  );
}
