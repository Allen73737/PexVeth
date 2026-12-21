import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, Play, Search, Sparkles, Square, Users } from "lucide-react";
import { API_PATHS, COUNCIL_MAX_MODELS, CouncilStreamEventSchema, SMART_MODELS, type CouncilStage, type ModelSummary } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { chatKeys, createConversation, listModels, readSse } from "./api";
import { Markdown } from "./Markdown";
import { costLabel } from "./ModelPicker";
import { useChat } from "./store";

interface MemberState {
  model: string;
  draft: string;
  draftStatus: "waiting" | "streaming" | "done" | "error";
  draftMs?: number;
  draftTokens?: number | null;
  critique: string;
  critiqueStatus: "idle" | "streaming" | "done" | "error";
  error?: string;
}

const LABELS = ["A", "B", "C", "D"];

/**
 * Multi-model Council (Mixture-of-Agents): runs 2-4 models in parallel, runs anonymous peer
 * review critiques, and synthesizes one verified winning answer via the chosen judge model.
 */
export function CouncilView({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const [picked, setPicked] = useState<string[]>([]);
  const [judgeModel, setJudgeModel] = useState<string>("auto");
  const [critique, setCritique] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [filter, setFilter] = useState("");
  const [stage, setStage] = useState<CouncilStage | "done" | null>(null);
  const [members, setMembers] = useState<MemberState[]>([]);
  const [synthesis, setSynthesis] = useState("");
  const [resolvedJudge, setResolvedJudge] = useState<string | null>(null);
  const [synthError, setSynthError] = useState<string | null>(null);
  const [totalMs, setTotalMs] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [lastPrompt, setLastPrompt] = useState("");
  const abort = useRef<AbortController | null>(null);

  const byRef = useMemo(() => new Map((models.data ?? []).map((m) => [m.ref, m])), [models.data]);
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (models.data ?? []).filter((m) => !q || `${m.displayName} ${m.providerName} ${m.ref}`.toLowerCase().includes(q));
  }, [models.data, filter]);

  const toggle = (ref: string) => {
    setPicked((cur) => (cur.includes(ref) ? cur.filter((x) => x !== ref) : cur.length < COUNCIL_MAX_MODELS ? [...cur, ref] : cur));
  };

  const run = async () => {
    const text = prompt.trim();
    if (!text || picked.length < 2 || running) return;
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setLastPrompt(text);
    setStage("drafting");
    setSynthesis("");
    setResolvedJudge(null);
    setSynthError(null);
    setTotalMs(null);
    setMembers(picked.map((model) => ({ model, draft: "", draftStatus: "waiting", critique: "", critiqueStatus: "idle" })));

    const patchMember = (lane: number, fn: (m: MemberState) => MemberState) => setMembers((all) => all.map((m, i) => (i === lane ? fn(m) : m)));
    try {
      const res = await sessionActions.fetchStream(API_PATHS.chatCouncil, { prompt: text, models: picked, judgeModel, critique }, controller.signal);
      if (!res.body) throw new Error("The service returned an empty response.");
      for await (const e of readSse(res.body, CouncilStreamEventSchema)) {
        if (e.type === "stage") {
          setStage(e.stage);
        } else if (e.type === "draft") {
          const ev = e.event;
          if (ev.type === "delta") patchMember(e.lane, (m) => ({ ...m, draft: m.draft + ev.text, draftStatus: "streaming" }));
          else if (ev.type === "done") patchMember(e.lane, (m) => ({ ...m, draftStatus: "done", draftMs: ev.latencyMs, draftTokens: ev.usage.outputTokens }));
          else if (ev.type === "error") patchMember(e.lane, (m) => ({ ...m, draftStatus: "error", error: ev.message }));
        } else if (e.type === "critique") {
          const ev = e.event;
          if (ev.type === "delta") patchMember(e.lane, (m) => ({ ...m, critique: m.critique + ev.text, critiqueStatus: "streaming" }));
          else if (ev.type === "done") patchMember(e.lane, (m) => ({ ...m, critiqueStatus: "done" }));
          else if (ev.type === "error") patchMember(e.lane, (m) => ({ ...m, critiqueStatus: "error" }));
        } else if (e.type === "synthesis") {
          const ev = e.event;
          if (ev.type === "route") {
            setResolvedJudge(ev.model);
            setSynthesis("");
          } else if (ev.type === "delta") setSynthesis((s) => s + ev.text);
          else if (ev.type === "error") setSynthError(ev.message);
        } else if (e.type === "council_done") {
          setResolvedJudge(e.judgeModel);
          setTotalMs(e.totalMs);
          setStage("done");
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        setSynthError(msg);
        notify({ tone: "error", title: "Council failed", description: msg });
      }
    } finally {
      setRunning(false);
      abort.current = null;
    }
  };

  const keep = async () => {
    if (!synthesis.trim()) return;
    try {
      const c = await createConversation(undefined, undefined, { user: lastPrompt, assistant: synthesis, modelRef: resolvedJudge ?? judgeModel });
      await queryClient.invalidateQueries({ queryKey: chatKeys.list });
      useChat.getState().setActive(c.id);
      notify({ tone: "success", title: "Saved Council answer to Chat", description: "Synthesized from multiple models." });
      onClose();
    } catch (err) {
      notify({ tone: "error", title: "Could not save answer", description: err instanceof Error ? err.message : String(err) });
    }
  };

  const stageLabel =
    stage === "drafting"
      ? "Round 1/3 · Drafting independently in parallel…"
      : stage === "critiquing"
        ? "Round 2/3 · Anonymous peer review & cross-critique…"
        : stage === "synthesizing"
          ? "Round 3/3 · Judge synthesizing winning answer…"
          : stage === "done" && totalMs !== null
            ? `Completed in ${(totalMs / 1000).toFixed(1)}s`
            : null;

  return (
    <section className="compare council" aria-label="AI Council">
      <header className="compare__head">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onClick={onClose}>
          Back to chat
        </Button>
        <h2 className="compare__title">
          <Users size={18} strokeWidth={1.6} aria-hidden /> AI Council
        </h2>
        <span className="muted">2–{COUNCIL_MAX_MODELS} models debate via peer review, then a judge synthesizes the strongest answer.</span>
      </header>

      <div className="compare__setup">
        <div className="council__controls">
          <div className="model-picker__search">
            <Search size={13} strokeWidth={1.75} />
            <input placeholder="Filter council models…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter council models" />
          </div>
          {models.isPending ? (
            <Spinner label="Loading models" />
          ) : (
            <ul className="council__list" aria-label="Council models">
              {filtered.map((m: ModelSummary) => {
                const active = picked.includes(m.ref);
                return (
                  <li key={m.ref}>
                    <button
                      type="button"
                      className="council__chip"
                      aria-pressed={active}
                      disabled={running || (!active && picked.length >= COUNCIL_MAX_MODELS)}
                      onClick={() => toggle(m.ref)}
                    >
                      {active && <Check size={12} />}
                      <span>{m.displayName}</span>
                      <small className={`cost cost--${costLabel(m).toLowerCase()}`}>{costLabel(m)}</small>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="council__options">
            <label className="council__judge">
              <span>Judge model</span>
              <select className="input input--sm" value={judgeModel} disabled={running} onChange={(e) => setJudgeModel(e.target.value)}>
                <option value="auto">Auto (best free/local)</option>
                {SMART_MODELS.filter((x) => x !== "pexveth/auto").map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                {models.data?.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.displayName} ({costLabel(m)})
                  </option>
                ))}
              </select>
            </label>
            <label className="mcp__toggle">
              <input type="checkbox" checked={critique} disabled={running} onChange={(e) => setCritique(e.target.checked)} />
              Include anonymous peer critique round
            </label>
          </div>
        </div>

        <div className="compare__prompt">
          <textarea
            className="input input--area"
            rows={3}
            placeholder="Ask your toughest question — coding architecture, math proof, strategy, research synthesis…"
            aria-label="Prompt for the AI Council"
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
            <Button variant="primary" icon={<Play size={13} />} disabled={!prompt.trim() || picked.length < 2} onClick={() => void run()}>
              Convene Council ({picked.length}/{COUNCIL_MAX_MODELS})
            </Button>
          )}
        </div>
      </div>

      {stageLabel && (
        <p className="council__stage" role="status">
          <Sparkles size={14} strokeWidth={1.75} aria-hidden /> {stageLabel}
        </p>
      )}

      {(synthesis || synthError || stage === "synthesizing") && (
        <article className="council__verdict" aria-label="Synthesized answer">
          <header className="council__verdict-head">
            <strong>Winning Synthesized Answer</strong>
            {resolvedJudge && <span className="muted">Judge: {byRef.get(resolvedJudge)?.displayName ?? resolvedJudge}</span>}
            {stage === "done" && synthesis && (
              <Button size="sm" variant="primary" icon={<Check size={13} />} onClick={() => void keep()}>
                Save to Chat
              </Button>
            )}
          </header>
          {synthError ? (
            <p className="msg__error" role="alert">
              <AlertTriangle size={14} /> {synthError}
            </p>
          ) : synthesis ? (
            <div className="pv-selectable">
              <Markdown text={synthesis} />
            </div>
          ) : (
            <Spinner label="Synthesizing best answer" />
          )}
        </article>
      )}

      {members.length > 0 && (
        <div className="council__members">
          {members.map((m, i) => (
            <details key={m.model} className="council__member" open={stage === "drafting"}>
              <summary className="council__member-head">
                <strong>
                  Draft {LABELS[i] ?? i + 1}: {byRef.get(m.model)?.displayName ?? m.model}
                </strong>
                <span className="muted">
                  {m.draftStatus === "streaming"
                    ? "Drafting…"
                    : m.draftStatus === "error"
                      ? "Failed"
                      : m.draftMs != null
                        ? `${(m.draftMs / 1000).toFixed(1)}s${m.draftTokens != null ? ` · ${m.draftTokens} tok` : ""}`
                        : "Waiting…"}
                </span>
              </summary>
              {m.error ? (
                <p className="msg__error">{m.error}</p>
              ) : (
                <div className="council__member-body pv-selectable">
                  <Markdown text={m.draft || "…"} />
                  {m.critique && (
                    <div className="council__critique">
                      <h4>Peer critique</h4>
                      <Markdown text={m.critique} />
                    </div>
                  )}
                </div>
              )}
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
