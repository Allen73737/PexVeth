import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Sparkles, Trash2, X } from "lucide-react";
import { AgentColorSchema, AgentIconSchema, PRIVILEGED_AGENT_TOOLS, type Agent, type AgentInput, type AgentRoutine, type AgentTool } from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { chatKeys, listModels } from "../chat/api";
import { costLabel } from "../chat/ModelPicker";
import { useChat } from "../chat/store";
import { Markdown } from "../chat/Markdown";
import { agentKeys, deleteNote, draftAgent, forgetMemory, listMemories, listNotes, saveAgent } from "./api";
import { AGENT_ICONS } from "./Avatar";
import { AgentFace } from "./Face";
import { downloadText, fileName } from "./share";

const TOOLS: { id: AgentTool; label: string; hint: string }[] = [
  { id: "memory", label: "Memory", hint: "Remembers facts about you between chats" },
  { id: "notebook", label: "Notebook", hint: "Keeps plans, lists and drafts you can read and download" },
  { id: "reminders", label: "Reminders", hint: "Reminds you at a set time while PexVeth is open" },
  { id: "team", label: "Teamwork", hint: "Asks your other agents for help" },
  { id: "delegate_team", label: "Parallel team", hint: "Runs up to 6 teammates at the same time" },
  { id: "email", label: "Email", hint: "Reads your inbox; you approve each email it sends. Connect in Integrations" },
  { id: "calendar", label: "Calendar", hint: "Reads your events. Connect in Integrations" },
  { id: "wikipedia", label: "Wikipedia", hint: "Sends its search words to Wikipedia" },
  { id: "weather", label: "Weather", hint: "Sends the place name to Open-Meteo" },
  { id: "web_search", label: "Web search", hint: "Searches Brave, Tavily, or Wikipedia without opening pages" },
  { id: "fetch_url", label: "Web pages", hint: "Asks you before opening each page" },
  { id: "search_chats", label: "Your chats", hint: "Searches earlier conversations" },
  { id: "read_chat", label: "Read chats", hint: "Reads messages from chats it finds" },
  { id: "list_projects", label: "Your projects", hint: "Reads project names and instructions" },
  { id: "search_project", label: "Search projects", hint: "Searches inside your project files and notes" },
  { id: "calculate", label: "Calculator", hint: "Exact arithmetic" },
  { id: "current_time", label: "Clock", hint: "Knows today's date and time" },
  { id: "computer", label: "This computer", hint: "Opens apps, clicks and types. Windows asks you first; Esc stops it" },
  { id: "browser", label: "Browser", hint: "Uses websites in its own window; asks before each new site and each button" },
  { id: "mcp", label: "MCP servers", hint: "Every server you turned on; asks before each call" },
];
const EVERY = [
  [1, "Every hour"],
  [6, "Every 6 hours"],
  [12, "Every 12 hours"],
  [24, "Every day"],
  [168, "Every week"],
] as const;

/** ISO time → the local value a datetime-local input wants. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** The conversation starters, from a box with one per line. */
const lines = (text: string) =>
  text
    .split("\n")
    .map((s) => s.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 4);

/** Tomorrow at 8:00, local time. */
function firstRun(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.toISOString();
}

export function AgentEditor({ agent, initial, onClose, onSaved }: { agent: Agent | null; initial: AgentInput; onClose: () => void; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<AgentInput>(initial);
  const set = (patch: Partial<AgentInput>) => setForm((f) => ({ ...f, ...patch }));
  const setRoutine = (patch: Partial<AgentRoutine>) => setForm((f) => ({ ...f, routine: f.routine && { ...f.routine, ...patch } }));
  const [starters, setStarters] = useState(initial.starters.join("\n"));
  const allowPaid = useChat((s) => s.allowPaid);
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });

  const save = useMutation({
    mutationFn: () =>
      saveAgent(agent?.id ?? null, {
        ...form,
        starters: lines(starters),
      }),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: agentKeys.list });
      notify({ tone: "success", title: agent ? `${saved.name} saved` : `${saved.name} is ready` });
      onSaved();
    },
  });
  const incomplete = !form.name.trim() || !form.instructions.trim() || (form.routine !== null && !form.routine.prompt.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!incomplete) save.mutate();
  };

  return (
    <form className="auth agent-form" onSubmit={submit}>
      <header className="agent-form__head">
        <AgentFace agent={form} size={88} />
        <div className="agent-form__name">
          <label className="sr-only" htmlFor="agent-name">
            Name
          </label>
          <input id="agent-name" className="agent-form__title" autoFocus={!initial.name} maxLength={40} placeholder="Name your agent" value={form.name} onChange={(e) => set({ name: e.target.value })} />
          <label className="sr-only" htmlFor="agent-description">
            Description
          </label>
          <input id="agent-description" className="agent-form__sub" maxLength={200} placeholder="What it does, in one line" value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </div>
        <IconButton label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>

      {form.instructions.trim() && <ChangeInWords form={{ ...form, starters: lines(starters) }} onChange={(next) => (setForm(next), setStarters(next.starters.join("\n")))} />}

      <div className="agent-form__look">
        <div className="agent-form__swatches" role="radiogroup" aria-label="Colour">
          {AgentColorSchema.options.map((color) => (
            <label key={color} className="agent-swatch" data-color={color} title={color}>
              <input type="radio" name="agent-color" className="sr-only" aria-label={color} checked={form.color === color} onChange={() => set({ color })} />
            </label>
          ))}
        </div>
        <div className="agent-form__icons" role="radiogroup" aria-label="Icon">
          {AgentIconSchema.options.map((icon) => {
            const Icon = AGENT_ICONS[icon];
            return (
              <label key={icon} className="agent-icon" title={icon}>
                <input type="radio" name="agent-icon" className="sr-only" aria-label={icon} checked={form.icon === icon} onChange={() => set({ icon })} />
                <Icon size={17} strokeWidth={1.7} aria-hidden />
              </label>
            );
          })}
        </div>
      </div>

      <div className="field">
        <label className="field__label" htmlFor="agent-instructions">
          Personality and instructions
        </label>
        <textarea
          id="agent-instructions"
          className="input input--area"
          rows={7}
          maxLength={8000}
          placeholder="Who it is, how it speaks, how it works, and what it must never do."
          value={form.instructions}
          onChange={(e) => set({ instructions: e.target.value })}
        />
      </div>

      <fieldset className="field">
        <legend className="field__label">What it can use</legend>
        <div className="agent-form__tools">
          {TOOLS.map((t) => (
            <label key={t.id} className="agent-tool">
              <input
                type="checkbox"
                checked={form.tools.includes(t.id)}
                onChange={(e) => set({ tools: e.target.checked ? [...form.tools, t.id] : form.tools.filter((x) => x !== t.id) })}
              />
              <span>
                {t.label}
                <small>{t.hint}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="agent-form__row">
        <div className="field">
          <label className="field__label" htmlFor="agent-model">
            Model
          </label>
          <select id="agent-model" className="input" value={form.modelRef} onChange={(e) => set({ modelRef: e.target.value })}>
            <option value="auto">Auto (local, then free)</option>
            {/* Keep a saved model visible even when its provider is offline. */}
            {form.modelRef !== "auto" && !models.data?.some((m) => m.ref === form.modelRef) && <option value={form.modelRef}>{form.modelRef}</option>}
            {models.data?.map((m) => (
              <option key={m.ref} value={m.ref} disabled={costLabel(m) === "Paid" && !allowPaid && m.ref !== form.modelRef}>
                {m.displayName} ({costLabel(m)})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="agent-starters">
            Conversation starters <span className="field__optional">one per line, up to 4</span>
          </label>
          <textarea id="agent-starters" className="input input--area" rows={3} value={starters} onChange={(e) => setStarters(e.target.value)} />
        </div>
      </div>

      <div className="agent-routine">
        <label className="check">
          <input type="checkbox" checked={form.routine !== null} onChange={(e) => set({ routine: e.target.checked ? { prompt: "", everyHours: 24, nextAt: firstRun() } : null })} />
          <span>
            Work on a schedule
            <small>Runs while PexVeth is open and saves each result as a chat. It uses free and local models only, and waits for you when a tool needs approval.</small>
          </span>
        </label>
        {form.routine && (
          <>
            <div className="field">
              <label className="field__label" htmlFor="routine-prompt">
                What should it do?
              </label>
              <textarea
                id="routine-prompt"
                className="input input--area"
                rows={2}
                maxLength={4000}
                placeholder="Plan my day from what you know about my goals"
                value={form.routine.prompt}
                onChange={(e) => setRoutine({ prompt: e.target.value })}
              />
            </div>
            <div className="agent-form__row">
              <div className="field">
                <label className="field__label" htmlFor="routine-every">
                  How often
                </label>
                <select id="routine-every" className="input" value={form.routine.everyHours} onChange={(e) => setRoutine({ everyHours: Number(e.target.value) })}>
                  {EVERY.map(([hours, label]) => (
                    <option key={hours} value={hours}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="routine-next">
                  Next run
                </label>
                <input
                  id="routine-next"
                  className="input"
                  type="datetime-local"
                  required
                  value={toLocalInput(form.routine.nextAt)}
                  onChange={(e) => e.target.value && setRoutine({ nextAt: new Date(e.target.value).toISOString() })}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {agent && <Memories agent={agent} />}
      {agent && <Notes agent={agent} />}

      {save.isError && (
        <p className="auth__error" role="alert">
          {save.error.message}
        </p>
      )}
      <div className="button-row agent-form__foot">
        <Button type="submit" variant="primary" disabled={incomplete || save.isPending}>
          {save.isPending ? "Saving…" : agent ? "Save changes" : "Create agent"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** "Make it funnier": a model rewrites the form. Nothing is saved until the user saves. */
function ChangeInWords({ form, onChange }: { form: AgentInput; onChange: (next: AgentInput) => void }) {
  const [wish, setWish] = useState("");
  const [before, setBefore] = useState<AgentInput | null>(null);
  const change = useMutation({
    mutationFn: () => draftAgent(wish.trim(), form),
    onSuccess: (d) => {
      setBefore(form);
      setWish("");
      // A model never adds or removes the far-reaching tools.
      onChange({ ...form, ...d, tools: [...d.tools, ...form.tools.filter((t) => PRIVILEGED_AGENT_TOOLS.includes(t))] });
    },
  });
  const ready = wish.trim().length >= 3 && !change.isPending;
  return (
    <div className="agent-change">
      <div className="agent-change__row">
        <input
          className="input"
          aria-label="Change it in your own words"
          placeholder="Change it in your own words: make it funnier, shorter answers…"
          maxLength={2000}
          value={wish}
          disabled={change.isPending}
          onChange={(e) => setWish(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            // Enter belongs to this box, not to the whole form.
            e.preventDefault();
            if (ready) change.mutate();
          }}
        />
        <Button type="button" icon={<Sparkles size={14} strokeWidth={1.9} />} disabled={!ready} onClick={() => change.mutate()}>
          {change.isPending ? "Changing…" : "Change"}
        </Button>
        {before && !change.isPending && (
          <Button type="button" variant="ghost" onClick={() => (onChange(before), setBefore(null))}>
            Undo
          </Button>
        )}
      </div>
      {change.isError && (
        <p className="auth__error" role="alert">
          {change.error.message}
        </p>
      )}
    </div>
  );
}

function Notes({ agent }: { agent: Agent }) {
  const queryClient = useQueryClient();
  const notes = useQuery({ queryKey: agentKeys.notes(agent.id), queryFn: () => listNotes(agent.id) });
  const [confirm, setConfirm] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (noteId: string) => deleteNote(agent.id, noteId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.notes(agent.id) }),
    onError: (err) => notify({ tone: "error", title: "Could not delete that note", description: err.message }),
  });
  if (notes.isPending || (notes.isSuccess && notes.data.length === 0 && !agent.tools.includes("notebook"))) return null;
  return (
    <section className="agent-memories" aria-labelledby="notes-title">
      <h3 id="notes-title" className="field__label">
        {agent.name}'s notebook
      </h3>
      {notes.isError ? (
        <p className="auth__error" role="alert">
          {notes.error.message}
        </p>
      ) : notes.data.length === 0 ? (
        <p className="muted">Empty. Ask it to write something down.</p>
      ) : (
        notes.data.map((n) => (
          <details key={n.id} className="agent-note">
            <summary>{n.title}</summary>
            <div className="agent-note__body pv-selectable">
              <Markdown text={n.content} />
            </div>
            <div className="button-row">
              <Button type="button" size="sm" icon={<Download size={13} />} onClick={() => downloadText(fileName(n.title, "md"), n.content, "text/markdown")}>
                Download
              </Button>
              {confirm === n.id ? (
                <Button type="button" size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(n.id)}>
                  Delete for good
                </Button>
              ) : (
                <Button type="button" size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setConfirm(n.id)}>
                  Delete
                </Button>
              )}
            </div>
          </details>
        ))
      )}
    </section>
  );
}

function Memories({ agent }: { agent: Agent }) {
  const queryClient = useQueryClient();
  const memories = useQuery({ queryKey: agentKeys.memories(agent.id), queryFn: () => listMemories(agent.id) });
  const forget = useMutation({
    mutationFn: (memoryId: string) => forgetMemory(agent.id, memoryId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.memories(agent.id) }),
    onError: (err) => notify({ tone: "error", title: "Could not forget that", description: err.message }),
  });
  return (
    <section className="agent-memories" aria-labelledby="memories-title">
      <h3 id="memories-title" className="field__label">
        What {agent.name} remembers
      </h3>
      {memories.isPending ? (
        <Spinner label="Loading memories" />
      ) : memories.isError ? (
        <p className="auth__error" role="alert">
          {memories.error.message}
        </p>
      ) : memories.data.length === 0 ? (
        <p className="muted">Nothing yet. Tell it about yourself in a chat.</p>
      ) : (
        <ul>
          {memories.data.map((m) => (
            <li key={m.id}>
              <span>{m.content}</span>
              <IconButton label={`Forget: ${m.content}`} disabled={forget.isPending} onClick={() => forget.mutate(m.id)}>
                <X size={13} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
