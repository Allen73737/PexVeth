import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, Columns3, Play, Search, Square, X } from "lucide-react";
import { API_PATHS, COMPARE_MAX_MODELS, CompareStreamEventSchema, type ModelSummary } from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { chatKeys, createConversation, listModels, readSse } from "./api";
import { Markdown } from "./Markdown";
import { costLabel } from "./ModelPicker";
import { useChat } from "./store";

export interface LaneState {
  model: string;
  text: string;
  status: "waiting" | "streaming" | "done" | "error";
  error?: string;
  latencyMs?: number;
  outputTokens?: number | null;
  firstTokenMs?: number;
}

/** Output tokens per second, only when the provider reported tokens. */
export function tokensPerSecond(lane: Pick<LaneState, "outputTokens" | "latencyMs">): number | null {
  if (!lane.outputTokens || !lane.latencyMs) return null;
  return Math.round((lane.outputTokens / lane.latencyMs) * 1000);
}

/** One prompt, several models, side by side. Nothing is saved unless you keep an answer. */
export function CompareView({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const [picked, setPicked] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [lanes, setLanes] = useState<LaneState[]>([]);
  const [running, setRunning] = useState(false);
  const [lastPrompt, setLastPrompt] = useState("");
  const abort = useRef<AbortController | null>(null);

  const byRef = useMemo(() => new Map((models.data ?? []).map((m) => [m.ref, m])), [models.data]);

  const run = async () => {
    const text = prompt.trim();
    if (!text || picked.length < 2 || running) return;
    const controller = new AbortController();
    abort.current = controller;
    const started = performance.now();
    setRunning(true);
    setLastPrompt(text);
    setLanes(picked.map((model) => ({ model, text: "", status: "waiting" })));
    const patch = (lane: number, fn: (l: LaneState) => LaneState) => setLanes((all) => all.map((l, i) => (i === lane ? fn(l) : l)));
    try {
      const res = await sessionActions.fetchStream(API_PATHS.chatCompare, { prompt: text, models: picked }, controller.signal);
      if (!res.body) throw new Error("The service returned an empty response.");
      for await (const e of readSse(res.body, CompareStreamEventSchema)) {
        if (e.type !== "lane") continue;
        const ev = e.event;
        if (ev.type === "delta") {
          patch(e.lane, (l) => ({
            ...l,
            text: l.text + ev.text,
            status: "streaming",
            firstTokenMs: l.firstTokenMs ?? Math.round(performance.now() - started),
          }));
        } else if (ev.type === "done") {
          patch(e.lane, (l) => ({ ...l, status: "done", latencyMs: ev.latencyMs, outputTokens: ev.usage.outputTokens }));
        } else if (ev.type === "error") {
          patch(e.lane, (l) => ({ ...l, status: "error", error: ev.message }));
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) notify({ tone: "error", title: "Comparison failed", description: err instanceof Error ? err.message : String(err) });
    } finally {
      setLanes((all) => all.map((l) => (l.status === "waiting" || l.status === "streaming" ? { ...l, status: l.text ? "done" : "error", error: l.text ? l.error : "Stopped" } : l)));
      setRunning(false);
      abort.current = null;
    }
  };

  const keep = async (lane: LaneState) => {
    try {
      const c = await createConversation(undefined, undefined, { user: lastPrompt, assistant: lane.text, modelRef: lane.model });
      await queryClient.invalidateQueries({ queryKey: chatKeys.list });
      useChat.getState().setActive(c.id);
      notify({ tone: "success", title: "Saved as a new chat", description: `Kept the answer from ${byRef.get(lane.model)?.displayName ?? lane.model}.` });
      onClose();
    } catch (err) {
      notify({ tone: "error", title: "Could not save the answer", description: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <section className="compare" aria-label="Compare models">
      <header className="compare__head">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onClick={onClose}>
          Back to chat
        </Button>
        <h2 className="compare__title">
          <Columns3 size={18} strokeWidth={1.6} aria-hidden /> Compare models
        </h2>
        <span className="muted">Same prompt, up to {COMPARE_MAX_MODELS} models. Nothing is saved unless you keep an answer.</span>
      </header>

      <div className="compare__setup">
        <ModelChooser models={models.data ?? []} loading={models.isPending} picked={picked} onChange={setPicked} disabled={running} />
        <div className="compare__prompt">
          <textarea
            className="input input--area"
            rows={3}
            placeholder="Ask something to compare, e.g. “Explain closures in JavaScript with an example”"
            aria-label="Prompt to compare"
            value={prompt}
            disabled={running}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void run();
            }}
          />
          {running ? (
            <Button icon={<Square size={13} />} onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button variant="primary" icon={<Play size={14} />} disabled={!prompt.trim() || picked.length < 2} onClick={() => void run()}>
              Compare {picked.length >= 2 ? picked.length : ""}
            </Button>
          )}
        </div>
        {picked.length < 2 && <p className="muted compare__hint">Pick at least two models.</p>}
      </div>

      {lanes.length > 0 && (
        <div className="compare__grid" style={{ gridTemplateColumns: `repeat(${lanes.length}, minmax(0, 1fr))` }}>
          {lanes.map((lane) => {
            const m = byRef.get(lane.model);
            const tps = tokensPerSecond(lane);
            return (
              <article key={lane.model} className="compare__lane" data-status={lane.status}>
                <header className="compare__lane-head">
                  <span className="compare__lane-name" title={lane.model}>
                    {m?.displayName ?? lane.model}
                  </span>
                  {m && <span className={`cost cost--${costLabel(m).toLowerCase()}`}>{costLabel(m)}</span>}
                </header>
                <div className="compare__lane-body pv-selectable">
                  {lane.text ? <Markdown text={lane.text} /> : lane.status === "waiting" || lane.status === "streaming" ? <span className="typing" aria-label="Generating" /> : null}
                  {lane.status === "error" && (
                    <p className="msg__error" role="status">
                      <AlertTriangle size={14} /> {lane.error ?? "Failed"}
                    </p>
                  )}
                </div>
                <footer className="compare__lane-foot">
                  <span className="muted">
                    {[
                      lane.firstTokenMs !== undefined ? `first token ${(lane.firstTokenMs / 1000).toFixed(1)}s` : null,
                      lane.latencyMs !== undefined ? `total ${(lane.latencyMs / 1000).toFixed(1)}s` : null,
                      lane.outputTokens != null ? `${lane.outputTokens} tokens` : null,
                      tps ? `${tps} tok/s` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {lane.status === "done" && lane.text && !running && (
                    <Button size="sm" variant="primary" icon={<Check size={13} />} onClick={() => void keep(lane)}>
                      Keep this answer
                    </Button>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function ModelChooser({
  models,
  loading,
  picked,
  onChange,
  disabled,
}: {
  models: ModelSummary[];
  loading: boolean;
  picked: string[];
  onChange: (refs: string[]) => void;
  disabled: boolean;
}) {
  const [filter, setFilter] = useState("");
  const shown = models.filter((m) => `${m.displayName} ${m.ref}`.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 60);
  const toggle = (ref: string) => {
    if (picked.includes(ref)) onChange(picked.filter((r) => r !== ref));
    else if (picked.length < COMPARE_MAX_MODELS) onChange([...picked, ref]);
  };
  return (
    <div className="chooser">
      <div className="chooser__picked" aria-label="Chosen models">
        {picked.map((ref) => (
          <span key={ref} className="chip chooser__chip">
            {models.find((m) => m.ref === ref)?.displayName ?? ref}
            <IconButton label={`Remove ${ref}`} disabled={disabled} onClick={() => toggle(ref)}>
              <X size={11} />
            </IconButton>
          </span>
        ))}
        {picked.length === 0 && <span className="muted">No models chosen yet.</span>}
      </div>
      <div className="convos__search chooser__search" role="search">
        <Search size={14} strokeWidth={1.75} aria-hidden className="convos__search-icon" />
        <input className="input input--sm" placeholder="Find models" aria-label="Find models" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {loading ? (
        <Spinner label="Loading models" />
      ) : models.length === 0 ? (
        <p className="muted">No models are available. Add a provider in Settings → Providers.</p>
      ) : (
        <ul className="chooser__list" aria-label="Available models">
          {shown.map((m) => {
            const on = picked.includes(m.ref);
            return (
              <li key={m.ref}>
                <button
                  type="button"
                  className="chooser__item"
                  aria-pressed={on}
                  disabled={disabled || (!on && picked.length >= COMPARE_MAX_MODELS)}
                  onClick={() => toggle(m.ref)}
                >
                  <span className="chooser__check">{on && <Check size={12} />}</span>
                  <span className="chooser__name">{m.displayName}</span>
                  <span className={`cost cost--${costLabel(m).toLowerCase()}`}>{costLabel(m)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
