import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, MessagesSquare, Mic, Pencil, RefreshCw, Sparkles, Square, Trash2 } from "lucide-react";
import { API_PATHS, MeetingListResponseSchema, MeetingResponseSchema, type Meeting } from "@pexveth/api-contracts";
import { Button, EmptyState, IconButton, Spinner, cx } from "@pexveth/shared-ui";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { VOICE_KEY, voiceState } from "../../services/speech";
import { sessionActions } from "../../stores/session";
import { downloadText, fileName } from "../agents/share";
import { Markdown } from "../chat/Markdown";
import { useChat } from "../chat/store";
import { discardWaiting, meetingPath, retryNow, startMeeting, stopMeeting, useRecorder } from "./recorder";

const LIST = ["meetings"];
const failed = (title: string) => (e: Error) => notify({ tone: "error", title, description: e.message });
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1_000) % 60).padStart(2, "0")}`;
const NOTES_TIMEOUT_MS = 15 * 60_000;

export function meetingToMarkdown(m: Meeting): string {
  const said = m.lines.map((l) => `**${l.who === "me" ? "Me" : "Others"}** (${clock(l.at)}): ${l.text}`).join("\n\n");
  return `# ${m.title}\n\n${new Date(m.createdAt).toLocaleString()}\n\n${m.notes ? `${m.notes}\n\n` : ""}## Transcript\n\n${said || "Nothing was said."}\n`;
}

export function Meetings({ initial }: { initial: string | null }) {
  const [open, setOpen] = useState<string | null>(initial);
  const heard = useRecorder((s) => s.heard);
  const queryClient = useQueryClient();
  useEffect(() => void queryClient.invalidateQueries({ queryKey: LIST }), [heard, queryClient]);
  const list = useQuery({ queryKey: LIST, queryFn: async () => MeetingListResponseSchema.parse(await sessionActions.request(API_PATHS.meetings)).meetings });

  return (
    <div className="kb">
      <div className="kb__main">
        <Recorder onStarted={setOpen} />
        {open ? (
          <MeetingView key={open} id={open} onDeleted={() => setOpen(null)} />
        ) : (
          <EmptyState icon={<Mic size={28} strokeWidth={1.5} />} title="Notes from your meetings">
            Record a meeting and PexVeth writes down what is said as you talk, then sums it up with decisions and to-dos.
          </EmptyState>
        )}
      </div>
      <aside className="kb__side" aria-label="Meetings">
        <h2 className="panel__title">Meetings</h2>
        {list.isPending && <Spinner label="Loading meetings" />}
        {list.isError && <p className="callout callout--error">{list.error.message}</p>}
        {list.data?.length === 0 && <p className="muted">None yet.</p>}
        <ul className="kb__folders">
          {list.data?.map((m) => (
            <li key={m.id}>
              <button type="button" className={cx("meeting-row", m.id === open && "meeting-row--on")} aria-current={m.id === open || undefined} onClick={() => setOpen(m.id)}>
                <span className="kb__folder-name">{m.title}</span>
                <span className="muted">
                  {new Date(m.createdAt).toLocaleDateString()} · {m.minutes} min{m.hasNotes ? " · notes" : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

function Recorder({ onStarted }: { onStarted: (id: string) => void }) {
  const r = useRecorder();
  const voice = useQuery({ queryKey: VOICE_KEY, queryFn: voiceState });
  const [title, setTitle] = useState("");
  const [pc, setPc] = useState(true);

  if (r.phase === "recording" || r.phase === "finishing") {
    return (
      <section className="meeting-live" aria-label="Recording">
        <div className="agent-change__row">
          <span className={cx("meeting-dot", r.phase === "recording" && "meeting-dot--on")} aria-hidden />
          <strong>{r.phase === "recording" ? <Elapsed since={r.startedAt} /> : "Writing down the last words…"}</strong>
          {r.phase === "recording" && (
            <>
              <meter className="meeting-level" aria-label="Microphone level" min={0} max={0.15} value={Math.min(0.15, r.level)} />
              <span className="muted">{r.pcSound ? "Microphone and PC sound" : "Microphone only"}</span>
              <Button variant="danger" icon={<Square size={12} fill="currentColor" />} onClick={() => void stopMeeting()}>
                Stop
              </Button>
            </>
          )}
        </div>
        {r.problem ? (
          <div className="callout callout--error">
            <p>
              {r.problem} {r.waiting} {r.waiting === 1 ? "piece is" : "pieces are"} waiting and will be tried again.
            </p>
            <div className="button-row">
              <Button size="sm" icon={<RefreshCw size={13} />} onClick={retryNow}>
                Try now
              </Button>
              {r.phase === "finishing" && (
                <Button size="sm" variant="ghost" onClick={discardWaiting}>
                  Leave them out
                </Button>
              )}
            </div>
          </div>
        ) : (
          r.waiting > 1 && <p className="field__hint">{r.waiting} pieces of speech are waiting to be written down.</p>
        )}
      </section>
    );
  }

  const start = async (e: FormEvent) => {
    e.preventDefault();
    const id = await startMeeting(title.trim() || `Meeting, ${new Date().toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`, pc);
    if (id) {
      setTitle("");
      onStarted(id);
    }
  };
  const uses = voice.data?.uses;
  return (
    <form className="meeting-live" onSubmit={(e) => void start(e)}>
      <div className="agent-change__row">
        <input className="input" aria-label="Meeting name" placeholder="Name (optional)" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        <Button type="submit" variant="primary" icon={<Mic size={14} />} disabled={!uses || r.phase === "starting"}>
          Record
        </Button>
      </div>
      <label className="meeting-check">
        <input type="checkbox" checked={pc} onChange={(e) => setPc(e.target.checked)} /> Also record what this PC plays, for online meetings
      </label>
      {pc && uses && <p className="field__hint">Windows will ask what to share: choose “Entire screen” and turn on the system audio. PexVeth uses only the sound, not the picture.</p>}
      {voice.isError && <p className="auth__error">{voice.error.message}</p>}
      {uses === "local" && <p className="field__hint">Speech is turned into text by Whisper on this PC and isn't sent anywhere. The sound isn't kept. Tell the others that you are recording.</p>}
      {uses === "groq" && <p className="field__hint">Speech is sent to Groq to be turned into text. The sound isn't kept by PexVeth. Tell the others that you are recording. To keep it on this PC, run a Whisper server.</p>}
      {uses === null && (
        <div className="callout">
          <p>
            Turning speech into text needs a program on this PC. PexVeth works with <strong>whisper.cpp</strong>, which is free: download it and a model from its GitHub page, then start it with
          </p>
          <code className="pv-selectable">whisper-server -m ggml-small.bin</code>
          <p>Or add a Groq key in Settings; then your speech is sent to Groq.</p>
          <div className="button-row">
            <Button size="sm" icon={<RefreshCw size={13} />} disabled={voice.isFetching} onClick={() => void voice.refetch()}>
              Look again
            </Button>
            <Button size="sm" onClick={() => useLayout.getState().openSettings("providers")}>
              Add a key
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}

export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <>Recording {clock(Math.max(0, now - since))}</>;
}

function MeetingView({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const queryClient = useQueryClient();
  const key = [...LIST, id];
  const at = (p: string) => meetingPath(p, id);
  const live = useRecorder((s) => s.id === id);
  const model = useChat((s) => s.modelRef);
  const allowPaid = useChat((s) => s.allowPaid);
  const [draft, setDraft] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const meeting = useQuery({ queryKey: key, queryFn: async () => MeetingResponseSchema.parse(await sessionActions.request(at(API_PATHS.meeting))).meeting });
  const done = (body: unknown) => {
    const next = MeetingResponseSchema.parse(body).meeting;
    queryClient.setQueryData(key, next);
    void queryClient.invalidateQueries({ queryKey: LIST, exact: true });
    return next;
  };
  const write = useMutation({ mutationFn: () => sessionActions.request(at(API_PATHS.meetingNotes), { method: "POST", body: { model, allowPaid }, timeoutMs: NOTES_TIMEOUT_MS }), onSuccess: done, onError: failed("The notes weren't written") });
  const save = useMutation({
    mutationFn: (body: { title?: string; notes?: string }) => sessionActions.request(at(API_PATHS.meeting), { method: "PATCH", body }),
    onSuccess: (body) => {
      done(body);
      setDraft(null);
      setName(null);
    },
    onError: failed("Couldn't save"),
  });
  const discuss = useMutation({
    mutationFn: () => sessionActions.request(at(API_PATHS.meetingChat), { method: "POST", body: { model } }),
    onSuccess: (body) => {
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      useChat.getState().setActive(done(body).conversationId);
      useLayout.getState().setActiveWorkspace("chat");
    },
    onError: failed("Couldn't open the chat"),
  });
  const remove = useMutation({
    mutationFn: () => sessionActions.request<void>(at(API_PATHS.meeting), { method: "DELETE" }),
    onSuccess: () => {
      onDeleted();
      queryClient.removeQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: LIST, exact: true });
    },
    onError: failed("Couldn't delete the meeting"),
  });

  if (meeting.isPending) return <Spinner label="Loading the meeting" />;
  if (meeting.isError) return <p className="callout callout--error">{meeting.error.message}</p>;
  const m = meeting.data;
  return (
    <article className="meeting" aria-label={m.title}>
      <header className="meeting-head">
        {name === null ? (
          <>
            <h2 className="panel__title">{m.title}</h2>
            <IconButton label="Rename the meeting" onClick={() => setName(m.title)}>
              <Pencil size={13} />
            </IconButton>
          </>
        ) : (
          <form
            className="agent-change__row"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) save.mutate({ title: name.trim() });
            }}
          >
            <input className="input" aria-label="New name" autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            <Button size="sm" type="submit" disabled={!name.trim() || save.isPending}>
              Save
            </Button>
          </form>
        )}
      </header>
      <div className="button-row">
        <Button variant={m.hasNotes ? "secondary" : "primary"} icon={<Sparkles size={14} />} disabled={live || !m.lines.length || write.isPending || draft !== null} onClick={() => write.mutate()}>
          {write.isPending ? "Writing notes…" : m.hasNotes ? "Write notes again" : "Write notes"}
        </Button>
        <Button icon={<MessagesSquare size={14} />} disabled={live || !m.lines.length || discuss.isPending} onClick={() => discuss.mutate()}>
          Ask about it
        </Button>
        <Button icon={<Download size={14} />} disabled={!m.lines.length} onClick={() => downloadText(fileName(m.title, "md"), meetingToMarkdown(m), "text/markdown")}>
          Save as a file
        </Button>
        {confirm ? (
          <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Delete for good
          </Button>
        ) : (
          <IconButton label="Delete the meeting" disabled={live} onClick={() => setConfirm(true)}>
            <Trash2 size={14} />
          </IconButton>
        )}
      </div>
      <p className="field__hint">Notes and questions use the model chosen in Chat ({model}). If it runs online, the text of the meeting is sent to it.{m.hasNotes ? " Writing notes again replaces these." : ""}</p>

      {(m.hasNotes || draft !== null) && (
        <section className="kb__answer" aria-label="Notes">
          {draft === null ? (
            <>
              <Markdown text={m.notes} />
              <div className="button-row">
                <Button size="sm" icon={<Pencil size={13} />} disabled={write.isPending} onClick={() => setDraft(m.notes)}>
                  Edit
                </Button>
              </div>
            </>
          ) : (
            <>
              <textarea className="input meeting-notes" aria-label="Notes" value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="button-row">
                <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => save.mutate({ notes: draft })}>
                  Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
              </div>
            </>
          )}
        </section>
      )}

      <section aria-label="Transcript">
        <h3 className="panel__title">Transcript</h3>
        {m.lines.length === 0 && <p className="muted">{live ? "Listening. Words appear here after the first pause." : "Nothing was said."}</p>}
        <ol className="meeting-lines pv-selectable">
          {m.lines.map((l, i) => (
            <li key={i} data-who={l.who}>
              <span className="muted">
                {l.who === "me" ? "Me" : "Others"} {clock(l.at)}
              </span>
              <span>{l.text}</span>
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}
