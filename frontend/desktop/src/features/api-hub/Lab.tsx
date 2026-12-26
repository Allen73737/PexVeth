import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FlaskConical, Pencil, Play, Plus, Square, Trash2, X } from "lucide-react";
import {
  API_PATHS,
  LAB_MAX_CASES,
  LAB_MAX_MODELS,
  LabRunListResponseSchema,
  LabRunResponseSchema,
  LabSetListResponseSchema,
  LabSetResponseSchema,
  labStandings,
  MODEL_ALIAS_MAX_MODELS,
  MODEL_ALIAS_PREFIX,
  type LabCase,
  type LabCheck,
  type LabRun,
  type LabSet,
  type ModelSummary,
  type SaveLabSetRequest,
} from "@pexveth/api-contracts";
import { Button, Dialog, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { chatKeys, listModels } from "../chat/api";
import { Markdown } from "../chat/Markdown";
import { costLabel } from "../chat/ModelPicker";

const path = (p: string, id: string) => p.replace(/:setId|:runId/, encodeURIComponent(id));
const keys = { sets: ["lab"] as const, runs: (setId: string) => ["lab", setId, "runs"] as const };
const CHECKS: Record<LabCheck["type"], { label: string; field: string | null; placeholder: string }> = {
  judge: { label: "A model marks it", field: "A good answer…", placeholder: "Names all three causes and stays under 100 words." },
  contains: { label: "Must contain", field: "Words", placeholder: "Canberra" },
  equals: { label: "Must be exactly", field: "Answer", placeholder: "42" },
  matches: { label: "Must match a pattern", field: "Pattern", placeholder: "^\\d{4}-\\d{2}-\\d{2}$" },
  json: { label: "Must be JSON", field: "With these keys (optional)", placeholder: "name, price" },
};
const newCase = (): LabCase => ({ id: crypto.randomUUID().slice(0, 8), prompt: "", check: { type: "judge", value: "" } });
const percent = (n: number) => `${Math.round(n * 100)}%`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const dollars = (micros: number) => (micros === 0 ? "Free" : `$${(micros / 1_000_000).toFixed(micros < 10_000 ? 5 : 3)}`);

/** Your own prompts, run on several models and scored for quality, speed and cost. */
export function LabPanel() {
  const queryClient = useQueryClient();
  const sets = useQuery({ queryKey: keys.sets, queryFn: async () => LabSetListResponseSchema.parse(await sessionActions.request(API_PATHS.labSets)).sets });
  const [editing, setEditing] = useState<LabSet | "new" | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => sessionActions.request<void>(path(API_PATHS.labSet, id), { method: "DELETE", body: {} }),
    onSuccess: async () => {
      setConfirm(null);
      await queryClient.invalidateQueries({ queryKey: keys.sets });
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete the test", description: err.message }),
  });
  const open = sets.data?.find((s) => s.id === openId);
  return (
    <section className="hub__panel" aria-labelledby="lab-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="lab-title" className="settings__subtitle">
            Model test lab
          </h2>
          <p className="muted">Find the best model for your own work. Write prompts and what a good answer is, run them on several models, and compare quality, speed and cost.</p>
        </div>
        <Button variant="primary" icon={<Plus size={15} strokeWidth={2} />} onClick={() => setEditing("new")}>
          New test
        </Button>
      </div>
      {sets.isPending ? (
        <Spinner label="Loading tests" />
      ) : sets.isError ? (
        <p className="callout callout--error">{sets.error.message}</p>
      ) : sets.data.length === 0 ? (
        <p className="muted">No tests yet. Five to ten prompts you really use say more than any public ranking.</p>
      ) : (
        <ul className="aliases">
          {sets.data.map((s) => (
            <li key={s.id} className="aliases__item">
              <FlaskConical size={16} strokeWidth={1.6} aria-hidden className="aliases__icon" />
              <div className="aliases__body">
                <strong>{s.name}</strong>
                <span className="muted">
                  {s.cases.length} {s.cases.length === 1 ? "prompt" : "prompts"}
                </span>
              </div>
              <Button size="sm" aria-expanded={openId === s.id} onClick={() => setOpenId(openId === s.id ? null : s.id)}>
                {openId === s.id ? "Close" : "Open"}
              </Button>
              <IconButton label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                <Pencil size={14} strokeWidth={1.6} />
              </IconButton>
              {confirm === s.id ? (
                <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>
                  Delete with its results
                </Button>
              ) : (
                <IconButton label={`Delete ${s.name}`} onClick={() => setConfirm(s.id)}>
                  <Trash2 size={14} strokeWidth={1.6} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && <SetRuns key={open.id} set={open} />}
      <Dialog open={editing !== null} onClose={() => setEditing(null)} label={editing === "new" ? "New test" : "Edit test"} size="wide">
        {editing && (
          <SetForm
            set={editing === "new" ? null : editing}
            onDone={(saved) => {
              setEditing(null);
              if (saved) setOpenId(saved.id);
            }}
          />
        )}
      </Dialog>
    </section>
  );
}

function SetForm({ set, onDone }: { set: LabSet | null; onDone: (saved?: LabSet) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(set?.name ?? "");
  const [instructions, setInstructions] = useState(set?.instructions ?? "");
  const [cases, setCases] = useState<LabCase[]>(set?.cases ?? [newCase()]);
  const patch = (id: string, next: Partial<LabCase>) => setCases(cases.map((c) => (c.id === id ? { ...c, ...next } : c)));
  const save = useMutation({
    mutationFn: async () => {
      const body: SaveLabSetRequest = { name, instructions, cases };
      return LabSetResponseSchema.parse(await sessionActions.request(set ? path(API_PATHS.labSet, set.id) : API_PATHS.labSets, { method: set ? "PUT" : "POST", body })).set;
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: keys.sets });
      onDone(saved);
    },
    onError: (err) => notify({ tone: "error", title: "Could not save the test", description: err.message }),
  });
  const ready = !!name.trim() && cases.length > 0 && cases.every((c) => c.prompt.trim() && (c.check.type === "json" || c.check.value.trim()));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) save.mutate();
  };
  return (
    <form className="auth lab-form" onSubmit={submit}>
      <h2 className="auth__title">{set ? "Edit test" : "New test"}</h2>
      <div className="field">
        <label className="field__label" htmlFor="lab-name">
          Name
        </label>
        <input id="lab-name" className="input" autoFocus maxLength={80} value={name} placeholder="Customer replies" onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="lab-instructions">
          Instructions for every prompt <span className="field__optional">optional</span>
        </label>
        <textarea id="lab-instructions" className="input input--area" rows={2} maxLength={8000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </div>
      <ol className="lab-form__cases">
        {cases.map((c, i) => {
          const kind = CHECKS[c.check.type];
          return (
            <li key={c.id}>
              <div className="field">
                <label className="field__label" htmlFor={`lab-p-${c.id}`}>
                  Prompt {i + 1}
                </label>
                <textarea id={`lab-p-${c.id}`} className="input input--area" rows={3} value={c.prompt} onChange={(e) => patch(c.id, { prompt: e.target.value })} />
              </div>
              <div className="lab-form__check">
                <select className="input" aria-label={`How prompt ${i + 1} is marked`} value={c.check.type} onChange={(e) => patch(c.id, { check: { type: e.target.value as LabCheck["type"], value: c.check.value } })}>
                  {Object.entries(CHECKS).map(([type, k]) => (
                    <option key={type} value={type}>
                      {k.label}
                    </option>
                  ))}
                </select>
                <input className="input" aria-label={`${kind.field} (prompt ${i + 1})`} placeholder={kind.placeholder} value={c.check.value} onChange={(e) => patch(c.id, { check: { ...c.check, value: e.target.value } })} />
                {cases.length > 1 && (
                  <IconButton label={`Remove prompt ${i + 1}`} onClick={() => setCases(cases.filter((x) => x.id !== c.id))}>
                    <X size={13} />
                  </IconButton>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <Button size="sm" icon={<Plus size={13} />} disabled={cases.length >= LAB_MAX_CASES} onClick={() => setCases([...cases, newCase()])}>
        Add prompt
      </Button>
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={!ready || save.isPending}>
          {save.isPending ? "Saving…" : "Save test"}
        </Button>
        <Button variant="ghost" onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function SetRuns({ set }: { set: LabSet }) {
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const runs = useQuery({
    queryKey: keys.runs(set.id),
    queryFn: async () => LabRunListResponseSchema.parse(await sessionActions.request(path(API_PATHS.labSetRuns, set.id))).runs,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "running") ? 1_500 : false),
  });
  const [picked, setPicked] = useState<string[]>([]);
  const [judge, setJudge] = useState("");
  const [tries, setTries] = useState(1);
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const judged = set.cases.filter((c) => c.check.type === "judge").length;
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.runs(set.id) });
  const start = useMutation({
    mutationFn: async () =>
      LabRunResponseSchema.parse(await sessionActions.request(path(API_PATHS.labSetRuns, set.id), { method: "POST", body: { models: picked, tries, ...(judged ? { judge } : {}) } })).run,
    onSuccess: async (run) => {
      setShown(run.id);
      await refresh();
    },
    onError: (err) => notify({ tone: "error", title: "Could not start the test", description: err.message }),
  });

  const all = models.data ?? [];
  const byRef = new Map(all.map((m) => [m.ref, m]));
  const listed = all.filter((m) => !picked.includes(m.ref) && `${m.displayName} ${m.ref}`.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 30);
  const paid = [...picked, ...(judged && judge ? [judge] : [])].filter((r) => byRef.get(r) && costLabel(byRef.get(r)!) === "Paid");
  const calls = picked.length * tries * (set.cases.length + judged);
  const run = runs.data?.find((r) => r.id === shown) ?? runs.data?.[0];
  const running = runs.data?.some((r) => r.status === "running");

  return (
    <div className="lab">
      <div className="lab__setup">
        <div className="field">
          <span className="field__label">
            Models to test ({picked.length}/{LAB_MAX_MODELS})
          </span>
          {picked.length > 0 && (
            <ul className="lab__picked">
              {picked.map((r) => (
                <li key={r} className="chip">
                  {byRef.get(r)?.displayName ?? r}
                  <IconButton label={`Remove ${byRef.get(r)?.displayName ?? r}`} onClick={() => setPicked(picked.filter((x) => x !== r))}>
                    <X size={12} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          <input className="input" type="search" aria-label="Find models to test" placeholder="Find a model" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul className="lab__models">
            {listed.map((m) => (
              <li key={m.ref}>
                <button type="button" disabled={picked.length >= LAB_MAX_MODELS} onClick={() => setPicked([...picked, m.ref])}>
                  <span>{m.displayName}</span>
                  <span className="muted">
                    {m.providerName} · {costLabel(m)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="lab__options">
          {judged > 0 && (
            <div className="field">
              <label className="field__label" htmlFor="lab-judge">
                Marked by
              </label>
              <select id="lab-judge" className="input" value={judge} onChange={(e) => setJudge(e.target.value)}>
                <option value="">Choose a strong model…</option>
                {all.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.displayName} · {costLabel(m)}
                  </option>
                ))}
              </select>
              <small className="field__hint">It isn't told whose answer it marks. Marks are an opinion: read a few answers yourself.</small>
            </div>
          )}
          <div className="field">
            <label className="field__label" htmlFor="lab-tries">
              Times to ask each prompt
            </label>
            <select id="lab-tries" className="input" value={tries} onChange={(e) => setTries(Number(e.target.value))}>
              <option value={1}>Once</option>
              <option value={2}>Twice</option>
              <option value={3}>Three times, for steadier results</option>
            </select>
          </div>
          <Button variant="primary" icon={<Play size={14} />} disabled={!picked.length || (judged > 0 && !judge) || start.isPending || running} onClick={() => start.mutate()}>
            {running ? "Running…" : "Run test"}
          </Button>
          {picked.length > 0 && (
            <p className="muted">
              {calls} {calls === 1 ? "request" : "requests"} in all.
              {paid.length > 0 && ` ${paid.length === 1 ? "One model costs" : `${paid.length} models cost`} money: ${paid.map((r) => byRef.get(r)!.displayName).join(", ")}.`}
            </p>
          )}
        </div>
      </div>
      {runs.isError && <p className="callout callout--error">{runs.error.message}</p>}
      {(runs.data?.length ?? 0) > 1 && (
        <label className="lab__history">
          <span className="muted">Result from</span>
          <select className="input" value={run?.id} onChange={(e) => setShown(e.target.value)}>
            {runs.data!.map((r) => (
              <option key={r.id} value={r.id}>
                {new Date(r.startedAt).toLocaleString()}
              </option>
            ))}
          </select>
        </label>
      )}
      {run && <Results key={run.id} run={run} set={set} byRef={byRef} onChanged={refresh} />}
    </div>
  );
}

function Results({ run, set, byRef, onChanged }: { run: LabRun; set: LabSet; byRef: Map<string, ModelSummary>; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [alias, setAlias] = useState<string | null>(null);
  const stop = useMutation({ mutationFn: () => sessionActions.request(path(API_PATHS.labRunStop, run.id), { method: "POST", body: {} }), onSuccess: onChanged });
  const standings = labStandings(run);
  const chain = standings.filter((s) => s.quality !== null && s.quality > 0).map((s) => s.model).slice(0, MODEL_ALIAS_MAX_MODELS);
  const saveAlias = useMutation({
    mutationFn: () => sessionActions.request(API_PATHS.modelAliases, { method: "POST", body: { name: alias, description: `Best first in the test “${set.name}”`, models: chain } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["model-aliases"] });
      notify({ tone: "success", title: `Created ${MODEL_ALIAS_PREFIX}${alias}`, description: "It tries the winner first, then the others in order." });
      setAlias(null);
    },
    onError: (err) => notify({ tone: "error", title: "Could not create the alias", description: err.message }),
  });
  const total = run.models.length * run.cases.length * run.tries;
  const label = (ref: string) => byRef.get(ref)?.displayName ?? ref;
  return (
    <div className="lab__results">
      <p role="status" className="muted">
        {run.status === "running" ? `${run.answers.length} of ${total} answers in` : run.status === "stopped" ? `Stopped after ${run.answers.length} of ${total} answers` : `${total} answers`}
        {run.judge && ` · marked by ${label(run.judge)}`}
        {run.status === "running" && (
          <Button size="sm" variant="ghost" icon={<Square size={12} />} disabled={stop.isPending} onClick={() => stop.mutate()}>
            Stop
          </Button>
        )}
      </p>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Model</th>
            <th scope="col">Quality</th>
            <th scope="col">Typical time</th>
            <th scope="col">Cost of its answers</th>
            <th scope="col">
              <span className="sr-only">Answers</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {standings.map((s) => (
            <tr key={s.model}>
              <td>{label(s.model)}</td>
              <td>
                {s.quality === null ? "Not marked yet" : percent(s.quality)}
                {s.failed > 0 && <span className="muted"> · {s.failed} failed</span>}
              </td>
              <td>{s.medianMs === null ? "Unknown" : seconds(s.medianMs)}</td>
              <td>{s.costMicros === null ? "Unknown" : dollars(s.costMicros)}</td>
              <td className="table__actions">
                <Button size="sm" variant="ghost" aria-expanded={open === s.model} onClick={() => setOpen(open === s.model ? null : s.model)}>
                  {open === s.model ? "Hide answers" : "Answers"}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {open && (
        <ol className="lab__answers" aria-label={`Answers from ${label(open)}`}>
          {run.cases.flatMap((c) =>
            run.answers
              .filter((a) => a.model === open && a.caseId === c.id)
              .map((a) => (
                <li key={`${c.id}-${a.try}`}>
                  <p className="lab__prompt pv-selectable">{c.prompt}</p>
                  <p className="muted">
                    <strong>{a.error ? "Failed" : a.score === null ? "Not marked" : percent(a.score)}</strong>
                    {a.error ? ` · ${a.error}` : a.why ? ` · ${a.why}` : ""}
                  </p>
                  {a.text && (
                    <details>
                      <summary>Answer</summary>
                      <Markdown text={a.text} />
                    </details>
                  )}
                </li>
              )),
          )}
        </ol>
      )}
      {run.status !== "running" && chain.length > 0 && (
        <div className="lab__alias">
          {alias === null ? (
            <Button size="sm" onClick={() => setAlias(set.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40))}>
              Save the order as an alias
            </Button>
          ) : (
            <>
              <code>{MODEL_ALIAS_PREFIX}</code>
              <input className="input" aria-label="Alias name" maxLength={40} value={alias} onChange={(e) => setAlias(e.target.value.toLowerCase())} />
              <Button size="sm" variant="primary" disabled={!/^[a-z0-9][a-z0-9._-]*$/.test(alias) || alias === "auto" || saveAlias.isPending} onClick={() => saveAlias.mutate()}>
                Create
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAlias(null)}>
                Cancel
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
