import { Fragment, useState, type FormEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpenText, Bot, Brain, Copy, FileText, FolderKanban, FolderPlus, Mail, MessagesSquare, Mic, RefreshCw, Search, Sparkles, Trash2 } from "lucide-react";
import {
  API_PATHS,
  KnowledgeAnswerResponseSchema,
  KnowledgeFolderListResponseSchema,
  KnowledgeFolderResponseSchema,
  KnowledgeSearchResponseSchema,
  type KnowledgeFolder,
  type KnowledgeHit,
  type KnowledgeSource,
} from "@pexveth/api-contracts";
import { Button, EmptyState, IconButton, Spinner, cx } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { useChat } from "../chat/store";
import { listEmbeddingModels } from "../projects/api";
import { Meetings } from "./Meetings";
import { useRecorder } from "./recorder";

const SOURCES: { id: KnowledgeSource; label: string; icon: typeof Search }[] = [
  { id: "chats", label: "Chats", icon: MessagesSquare },
  { id: "projects", label: "Projects", icon: FolderKanban },
  { id: "notes", label: "Agent notes", icon: Bot },
  { id: "memories", label: "Memories", icon: Brain },
  { id: "meetings", label: "Meetings", icon: Mic },
  { id: "folders", label: "Folders", icon: FileText },
  { id: "email", label: "Email", icon: Mail },
];
const iconOf = (s: KnowledgeSource) => SOURCES.find((x) => x.id === s)!.icon;
const FOLDERS_KEY = ["knowledge", "folders"];
const path = (p: string, id: string) => p.replace(":folderId", encodeURIComponent(id));

/** «matched» words from the engine shown highlighted, as text: nothing in a snippet is ever treated as HTML. */
export function Highlight({ text }: { text: string }) {
  const parts = text.split(/(«[^»]*»)/g);
  return (
    <>
      {parts.map((p, i) => (p.startsWith("«") && p.endsWith("»") ? <mark key={i}>{p.slice(1, -1)}</mark> : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

/** An answer's [n] marks turned into links to the matching result. */
function Cited({ text, count }: { text: string; count: number }) {
  return (
    <>
      {text.split(/(\[\d+\])/g).map((p, i) => {
        const n = /^\[(\d+)\]$/.exec(p)?.[1];
        if (n && Number(n) >= 1 && Number(n) <= count) {
          return (
            <a key={i} href={`#hit-${n}`} className="cite" onClick={(e) => {
              e.preventDefault();
              document.getElementById(`hit-${n}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}>
              {p}
            </a>
          );
        }
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

export default function KnowledgeWorkspace() {
  const status = useSession((s) => s.status);
  if (status === "restoring") return <div className="chat-empty"><Spinner label="Restoring session" /></div>;
  if (status !== "signed_in") {
    return (
      <div className="chat-empty">
        <EmptyState icon={<BookOpenText size={28} strokeWidth={1.5} />} title="Sign in to search what you know">
          One search over your chats, projects, notes, memories and folders, with an answer that cites them.
        </EmptyState>
      </div>
    );
  }
  return <Tabs />;
}

function Tabs() {
  const live = useRecorder((s) => s.id);
  const [tab, setTab] = useState<"search" | "meetings">(live ? "meetings" : "search");
  const [meeting, setMeeting] = useState(live);
  const show = (id: string) => {
    setMeeting(id);
    setTab("meetings");
  };
  return (
    <div className="kb-page">
      <div className="kb__tabs" role="group" aria-label="Knowledge">
        {(["search", "meetings"] as const).map((t) => (
          <button key={t} type="button" className={cx("chip kb__chip", tab === t && "kb__chip--on")} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t === "search" ? <Search size={13} strokeWidth={1.7} aria-hidden /> : <Mic size={13} strokeWidth={1.7} aria-hidden />} {t === "search" ? "Find" : "Meeting notes"}
          </button>
        ))}
      </div>
      {tab === "search" ? <Knowledge onMeeting={show} /> : <Meetings key={meeting} initial={meeting} />}
    </div>
  );
}

function Knowledge({ onMeeting }: { onMeeting: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [sources, setSources] = useState<KnowledgeSource[]>(["chats", "projects", "notes", "memories", "meetings", "folders"]);
  const model = useChat((s) => s.modelRef);
  const allowPaid = useChat((s) => s.allowPaid);
  const [answer, setAnswer] = useState<{ text: string; model: string | null; hits: KnowledgeHit[]; problems: string[] } | null>(null);

  const find = useMutation({
    mutationFn: async (q: string) => KnowledgeSearchResponseSchema.parse(await sessionActions.request(API_PATHS.knowledgeSearch, { method: "POST", body: { query: q, sources } })),
    onMutate: () => setAnswer(null),
    onError: (e: Error) => notify({ tone: "error", title: "Search failed", description: e.message }),
  });
  const ask = useMutation({
    mutationFn: async (q: string) => KnowledgeAnswerResponseSchema.parse(await sessionActions.request(API_PATHS.knowledgeAnswer, { method: "POST", body: { query: q, sources, model, allowPaid } })),
    onSuccess: (r) => {
      setAnswer({ text: r.answer, model: r.model, hits: r.hits, problems: r.problems });
      find.reset();
    },
    onError: (e: Error) => notify({ tone: "error", title: "Couldn't answer", description: e.message }),
  });
  const shown = answer ?? find.data;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (query.trim().length >= 2) find.mutate(query.trim());
  };

  return (
    <div className="kb">
      <div className="kb__main">
        <header className="kb__head">
          <h1 className="page__title">Knowledge</h1>
          <p className="muted">Find anything you've said, saved or written, and get an answer with its sources.</p>
        </header>
        <form className="kb__search" onSubmit={submit} role="search">
          <Search size={18} strokeWidth={1.7} aria-hidden />
          <label className="sr-only" htmlFor="kb-q">
            Search everything
          </label>
          <input id="kb-q" className="kb__input" placeholder="What did we decide about billing?" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
          <Button type="submit" disabled={query.trim().length < 2 || find.isPending}>
            {find.isPending ? "Searching…" : "Search"}
          </Button>
          <Button variant="primary" icon={<Sparkles size={14} />} disabled={query.trim().length < 2 || ask.isPending} onClick={() => ask.mutate(query.trim())}>
            {ask.isPending ? "Thinking…" : "Answer"}
          </Button>
        </form>
        <div className="kb__sources" role="group" aria-label="Search in">
          {SOURCES.map((s) => {
            const on = sources.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                className={cx("chip kb__chip", on && "kb__chip--on")}
                aria-pressed={on}
                onClick={() => setSources((cur) => (on ? (cur.length > 1 ? cur.filter((x) => x !== s.id) : cur) : [...cur, s.id]))}
              >
                <s.icon size={13} strokeWidth={1.7} aria-hidden /> {s.label}
              </button>
            );
          })}
        </div>
        {sources.includes("email") && <p className="field__hint">Email is searched live in your inbox, which takes a few seconds.</p>}

        {answer && (
          <section className="kb__answer" aria-label="Answer">
            <p className="kb__answer-text pv-selectable">
              <Cited text={answer.text} count={shown?.hits.length ?? 0} />
            </p>
            <small className="muted">
              {answer.model ? `From ${answer.model}, using only the results below. ` : ""}The text of these results was sent to the model.
            </small>
          </section>
        )}
        {shown?.problems.map((p) => (
          <p key={p} className="callout">
            {p}
          </p>
        ))}
        {shown && (shown.hits.length === 0 ? <p className="muted">Nothing matches. Try other words, or more places to search.</p> : <Hits hits={shown.hits} onMeeting={onMeeting} />)}
      </div>
      <Folders />
    </div>
  );
}

function Hits({ hits, onMeeting }: { hits: KnowledgeHit[]; onMeeting: (id: string) => void }) {
  const setWorkspace = useLayout((s) => s.setActiveWorkspace);
  const open = (h: KnowledgeHit): (() => void) | null => {
    if (h.ref.conversationId) return () => {
      useChat.getState().setActive(h.ref.conversationId!);
      setWorkspace("chat");
    };
    if (h.ref.meetingId) return () => onMeeting(h.ref.meetingId!);
    if (h.source === "projects") return () => setWorkspace("projects");
    if (h.source === "notes") return () => setWorkspace("agents");
    if (h.source === "memories") return () => useLayout.getState().openSettings("memory");
    return null;
  };
  return (
    <ol className="kb__hits" aria-label="Results">
      {hits.map((h, i) => {
        const Icon = iconOf(h.source);
        const go = open(h);
        const where = h.ref.path ? `${h.ref.path}${h.ref.line ? `:${h.ref.line}` : ""}` : null;
        return (
          <li key={h.id} id={`hit-${i + 1}`} className="kb__hit">
            <span className="kb__n">{i + 1}</span>
            <div className="kb__hit-body">
              <div className="kb__hit-head">
                <Icon size={14} strokeWidth={1.7} aria-hidden />
                {go ? (
                  <button type="button" className="kb__title" onClick={go}>
                    {h.title}
                  </button>
                ) : (
                  <span className="kb__title">{h.title}</span>
                )}
                {h.match !== "keyword" && <span className="kb__match">{h.match === "both" ? "words and meaning" : "by meaning"}</span>}
                {h.at && <span className="muted kb__at">{new Date(h.at).toLocaleDateString()}</span>}
              </div>
              <p className="kb__snippet pv-selectable">
                <Highlight text={h.snippet} />
              </p>
              {where && (
                <span className="kb__where">
                  <code className="pv-selectable">{where}</code>
                  <IconButton label={`Copy ${where}`} onClick={() => void navigator.clipboard?.writeText(where).then(() => notify({ tone: "success", title: "Copied" }))}>
                    <Copy size={12} strokeWidth={1.6} />
                  </IconButton>
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Folders() {
  const queryClient = useQueryClient();
  const folders = useQuery({
    queryKey: FOLDERS_KEY,
    queryFn: async () => KnowledgeFolderListResponseSchema.parse(await sessionActions.request(API_PATHS.knowledgeFolders)),
    refetchInterval: (q) => (q.state.data?.folders.some((f) => f.status === "indexing") ? 1500 : false),
  });
  const [typed, setTyped] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: FOLDERS_KEY });
  const failed = (title: string) => (e: Error) => notify({ tone: "error", title, description: e.message });
  const add = useMutation({
    mutationFn: async (p: string) => KnowledgeFolderResponseSchema.parse(await sessionActions.request(API_PATHS.knowledgeFolders, { method: "POST", body: { path: p } })),
    onSuccess: () => {
      setTyped("");
      return refresh();
    },
    onError: failed("Couldn't add the folder"),
  });
  const pick = async () => {
    const chosen = await invoke<string | null>("folder_pick");
    if (chosen) add.mutate(chosen);
  };

  if (folders.isPending) return <aside className="kb__side"><Spinner label="Loading folders" /></aside>;
  if (folders.isError) return <aside className="kb__side"><p className="callout callout--error">{folders.error.message}</p></aside>;
  return (
    <aside className="kb__side" aria-label="Folders">
      <h2 className="panel__title">Folders</h2>
      {!folders.data.available ? (
        <p className="muted">Folders on your PC can be searched in the desktop app.</p>
      ) : (
        <>
          <p className="muted">Add folders of notes, documents or code. They're read on this PC; nothing is uploaded.</p>
          <ul className="kb__folders">
            {folders.data.folders.map((f) => (
              <FolderRow key={f.id} folder={f} onChanged={() => void refresh()} />
            ))}
          </ul>
          {isNative() ? (
            <Button icon={<FolderPlus size={14} />} disabled={add.isPending} onClick={() => void pick()}>
              Add a folder
            </Button>
          ) : (
            <form
              className="agent-change__row"
              onSubmit={(e) => {
                e.preventDefault();
                if (typed.trim()) add.mutate(typed.trim());
              }}
            >
              <label className="sr-only" htmlFor="kb-folder">
                Folder path
              </label>
              <input id="kb-folder" className="input" placeholder="C:\\Users\\you\\Documents\\Notes" value={typed} onChange={(e) => setTyped(e.target.value)} />
              <Button type="submit" icon={<FolderPlus size={14} />} disabled={!typed.trim() || add.isPending}>
                Add
              </Button>
            </form>
          )}
        </>
      )}
    </aside>
  );
}

function FolderRow({ folder: f, onChanged }: { folder: KnowledgeFolder; onChanged: () => void }) {
  const models = useQuery({ queryKey: ["embedding-models"], queryFn: listEmbeddingModels, staleTime: 5 * 60_000 });
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState<{ model: string; online: boolean } | null>(null);
  const failed = (title: string) => (e: Error) => notify({ tone: "error", title, description: e.message });
  const update = useMutation({
    mutationFn: async (body: { embeddingModel: string | null; cloudConsent: boolean }) => sessionActions.request(path(API_PATHS.knowledgeFolder, f.id), { method: "PATCH", body }),
    onSuccess: () => {
      setPending(null);
      onChanged();
    },
    onError: failed("Couldn't change search by meaning"),
  });
  const reindex = useMutation({ mutationFn: () => sessionActions.request(path(API_PATHS.knowledgeFolderReindex, f.id), { method: "POST" }), onSuccess: onChanged });
  const remove = useMutation({ mutationFn: () => sessionActions.request<void>(path(API_PATHS.knowledgeFolder, f.id), { method: "DELETE" }), onSuccess: onChanged });
  const choose = (ref: string) => {
    if (!ref) return update.mutate({ embeddingModel: null, cloudConsent: false });
    const m = models.data?.find((x) => x.ref === ref);
    if (m?.locality === "local") return update.mutate({ embeddingModel: ref, cloudConsent: false });
    setPending({ model: ref, online: true });
  };

  let state: ReactNode;
  if (f.status === "indexing") state = <span className="muted">Reading files…</span>;
  else if (f.status === "error") state = <span className="auth__error">{f.error}</span>;
  else state = <span className="muted">{f.fileCount} files · {f.chunkCount} pieces</span>;

  return (
    <li className="kb__folder">
      <div className="kb__folder-head">
        <span className="kb__folder-name" title={f.path}>
          {f.name}
        </span>
        <IconButton label={`Read ${f.name} again`} disabled={f.status === "indexing"} onClick={() => reindex.mutate()}>
          <RefreshCw size={13} strokeWidth={1.6} />
        </IconButton>
        {confirm ? (
          <Button size="sm" variant="danger" onClick={() => remove.mutate()}>
            Remove
          </Button>
        ) : (
          <IconButton label={`Remove ${f.name}`} onClick={() => setConfirm(true)}>
            <Trash2 size={13} strokeWidth={1.6} />
          </IconButton>
        )}
      </div>
      <code className="kb__folder-path">{f.path}</code>
      {state}
      <label className="sr-only" htmlFor={`kb-model-${f.id}`}>
        Search {f.name} by meaning
      </label>
      <select id={`kb-model-${f.id}`} className="input" value={pending?.model ?? f.embeddingModel ?? ""} disabled={update.isPending} onChange={(e) => choose(e.target.value)}>
        <option value="">Keywords only</option>
        {(models.data ?? []).map((m) => (
          <option key={m.ref} value={m.ref}>
            By meaning: {m.displayName} ({m.locality === "local" ? "on this PC" : m.providerName})
          </option>
        ))}
      </select>
      {pending?.online && (
        <div className="kb__consent" role="alert">
          <p>This model runs online. To search by meaning, the text of every file in this folder will be sent to it.</p>
          <div className="button-row">
            <Button size="sm" variant="primary" onClick={() => update.mutate({ embeddingModel: pending.model, cloudConsent: true })}>
              Send and continue
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
