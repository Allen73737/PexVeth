import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import {
  AlertTriangle,
  ArrowUp,
  Brain,
  Bug,
  Check,
  ClipboardCopy,
  Download,
  Code2,
  Columns3,
  FileText,
  Folder,
  FolderInput,
  FolderX,
  Globe,
  GitBranch,
  ImagePlus,
  Lightbulb,
  MessagesSquare,
  Mic,
  MicOff,
  Palette,
  Paperclip,
  PictureInPicture2,
  Pencil,
  PenLine,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Users,
  Wrench,
  X,
} from "lucide-react";
import type { Agent, ConversationDetail, ConversationSummary, StoredMessage } from "@pexveth/api-contracts";
import { Button, EmptyState, IconButton, Spinner, SplitPane, cx } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { useSession } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { useAgents } from "../agents/api";
import { AgentAvatar } from "../agents/Avatar";
import { hideCompanion, showCompanion, useAgentMood, useDesktop, type Decision } from "../agents/desktop";
import { AgentFace } from "../agents/Face";
import { Stage } from "../agents/Stage";
import { isNative } from "../../services/native";
import { ServerPicker } from "./ServerPicker";
import { startVoice, stopVoice, useVoice } from "./voice";
import { VOICE_KEY, voiceState } from "../../services/speech";
import { addToList, branchConversation, chatKeys, createConversation, deleteConversation, getConversation, listConversations, renameFolder, searchConversations, updateConversation } from "./api";
import { attachmentsSize, composeMessage, MAX_ATTACHMENTS_CHARS, readAttachment, type Attachment } from "./attachments";
import { Markdown } from "./Markdown";
import { ModelPicker } from "./ModelPicker";
import { ProjectPicker } from "./ProjectPicker";
import { SkillPicker } from "./SkillPicker";
import { CompareView } from "./Compare";
import { CouncilView } from "./Council";
import { CanvasPane } from "./CanvasPane";
import { CHAT_IMAGES_MAX, isSupportedImage, readImage } from "./images";
import { makePicture, PictureBar, savePicture, usePicture, usePictureMakers } from "./Picture";
import { isDeclined, ToolCards, type ToolCardData } from "./ToolCards";
import { conversationToMarkdown, exportFileName } from "./export";
import { useChat } from "./store";
import { useReply } from "./useReply";

/** Starter prompts on an empty chat. Clicking one fills the composer; nothing is sent until you press Enter. */
const STARTERS = [
  { icon: Code2, title: "Explain code", prompt: "Explain what this code does, step by step, and point out any bugs:\n\n" },
  { icon: Bug, title: "Debug an error", prompt: "I'm getting this error. What causes it and how do I fix it?\n\n" },
  { icon: Lightbulb, title: "Plan a feature", prompt: "Help me plan this feature: goals, data model, API and edge cases.\n\nFeature: " },
  { icon: PenLine, title: "Write clearly", prompt: "Rewrite this to be clear and concise, keeping the meaning:\n\n" },
];

export default function ChatWorkspace() {
  const status = useSession((s) => s.status);
  const width = useChat((s) => s.sidebarWidth);
  const setWidth = useChat((s) => s.setSidebarWidth);

  if (status === "restoring") {
    return (
      <div className="shell__loading">
        <Spinner label="Restoring session" />
      </div>
    );
  }
  if (status !== "signed_in") return <SignedOutChat />;

  return (
    <SplitPane side={<ConversationList />} size={width} onSizeChange={setWidth} min={200} max={420} label="Resize conversation list">
      <ChatView />
    </SplitPane>
  );
}

function SignedOutChat() {
  const [open, setOpen] = useState(false);
  return (
    <div className="chat-empty">
      <EmptyState
        icon={<MessagesSquare size={28} strokeWidth={1.5} />}
        title="Sign in to start chatting"
        actions={
          <Button variant="primary" onClick={() => setOpen(true)}>
            Sign in
          </Button>
        }
      >
        Chat runs through the PexVeth service, which keeps your conversations and routes each message to a free or local model
        unless you allow paid ones.
      </EmptyState>
      <AuthDialog open={open} mode="sign_in" onClose={() => setOpen(false)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

function ConversationList() {
  const queryClient = useQueryClient();
  const activeId = useChat((s) => s.activeId);
  const setActive = useChat((s) => s.setActive);
  const modelRef = useChat((s) => s.modelRef);
  // Agents' routines add chats in the background.
  const list = useQuery({ queryKey: chatKeys.list, queryFn: listConversations, refetchInterval: 60_000 });
  const agents = useAgents(!!list.data?.some((c) => c.agentId)).data;
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const results = useQuery({ queryKey: ["chat", "search", query], queryFn: () => searchConversations(query), enabled: query.length > 0 });

  const create = useMutation({
    mutationFn: () => createConversation(modelRef === "auto" ? undefined : modelRef),
    onSuccess: (c) => {
      addToList(queryClient, c);
      setActive(c.id);
    },
    onError: (err) => notify({ tone: "error", title: "Could not start a chat", description: err.message }),
  });

  const folders = [...new Set((list.data ?? []).flatMap((c) => c.folder ?? []))].sort((a, b) => a.localeCompare(b));
  const rows = (folder: string | null) =>
    (list.data ?? [])
      .filter((c) => (c.folder ?? null) === folder)
      .map((c) => <ConversationRow key={c.id} convo={c} agent={agents?.find((a) => a.id === c.agentId)} active={c.id === activeId} onSelect={() => setActive(c.id)} />);

  // Drop a remembered selection that no longer exists (deleted elsewhere, other account).
  useEffect(() => {
    if (list.data && activeId && !list.data.some((c) => c.id === activeId)) setActive(null);
  }, [activeId, list.data, setActive]);

  return (
    <aside className="convos" aria-label="Conversations">
      <div className="convos__head">
        <Button variant="primary" className="convos__new" icon={<Plus size={14} strokeWidth={2} />} disabled={create.isPending} onClick={() => create.mutate()}>
          New chat
        </Button>
        <div className="convos__search" role="search">
          <Search size={13} strokeWidth={1.75} aria-hidden className="convos__search-icon" />
          <input
            className="input input--sm"
            type="search"
            aria-label="Search conversations"
            placeholder="Search chats"
            maxLength={200}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setSearch("")}
          />
        </div>
      </div>
      {query ? (
        results.isPending ? (
          <div className="convos__state">
            <Spinner label="Searching" />
          </div>
        ) : results.isError ? (
          <p className="convos__state" role="alert">
            Search failed: {results.error.message}
          </p>
        ) : results.data.length === 0 ? (
          <p className="convos__state muted">No chats match “{query}”.</p>
        ) : (
          <ul className="convos__list" aria-label="Search results">
            {results.data.map((c) => (
              <li key={c.id}>
                <button type="button" className="convos__result" data-active={c.id === activeId || undefined} onClick={() => setActive(c.id)}>
                  <span className="convos__result-title">{c.title}</span>
                  {c.snippet && <span className="convos__result-snippet">{c.snippet}</span>}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : list.isPending ? (
        <div className="convos__state">
          <Spinner label="Loading conversations" />
        </div>
      ) : list.isError ? (
        <div className="convos__state" role="alert">
          <p>Could not load conversations.</p>
          <Button size="sm" onClick={() => void list.refetch()}>
            Retry
          </Button>
        </div>
      ) : list.data.length === 0 ? (
        <p className="convos__state muted">No conversations yet.</p>
      ) : (
        <div className="convos__list">
          {folders.map((f) => (
            <FolderGroup key={f} name={f} open={list.data.some((c) => c.folder === f && c.id === activeId)}>
              {rows(f)}
            </FolderGroup>
          ))}
          <ul>{rows(null)}</ul>
          <datalist id="chat-folders">
            {folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </div>
      )}
    </aside>
  );
}

/** A folder of chats. It opens by itself when it holds the chat on screen. */
function FolderGroup({ name, open, children }: { name: string; open: boolean; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [shown, setShown] = useState(open);
  const [renaming, setRenaming] = useState(false);
  useEffect(() => {
    if (open) setShown(true);
  }, [open]);
  const change = useMutation({
    mutationFn: (to: string | null) => renameFolder(name, to),
    onSettled: () => queryClient.invalidateQueries({ queryKey: chatKeys.list }),
    onError: (err) => notify({ tone: "error", title: "Could not change the folder", description: err.message }),
  });
  return (
    <section className="convos__folder" aria-label={`Folder ${name}`}>
      {renaming ? (
        <InlineName
          label="Folder name"
          initial={name}
          maxLength={60}
          onDone={(next) => {
            setRenaming(false);
            if (next && next !== name) change.mutate(next);
          }}
        />
      ) : (
        <div className="convos__item">
          <button type="button" className="convos__select" aria-expanded={shown} onClick={() => setShown(!shown)}>
            <Folder size={14} strokeWidth={1.75} aria-hidden fill={shown ? "currentColor" : "none"} />
            <span className="convos__title">{name}</span>
          </button>
          <div className="convos__actions">
            <IconButton label={`Rename folder ${name}`} onClick={() => setRenaming(true)}>
              <Pencil size={13} />
            </IconButton>
            <IconButton label={`Remove folder ${name} and keep its chats`} disabled={change.isPending} onClick={() => change.mutate(null)}>
              <FolderX size={13} />
            </IconButton>
          </div>
        </div>
      )}
      {shown && <ul>{children}</ul>}
    </section>
  );
}

/** A one-line name box: Enter or leaving it saves, Esc gives up. Reports the trimmed text, or null. */
function InlineName({ label, initial, maxLength, list, onDone }: { label: string; initial: string; maxLength: number; list?: string; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (result: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(result);
  };
  return (
    <form
      className="convos__rename"
      onSubmit={(e) => {
        e.preventDefault();
        finish(value.trim());
      }}
    >
      <input
        className="input input--sm"
        autoFocus
        aria-label={label}
        placeholder={label}
        value={value}
        maxLength={maxLength}
        list={list}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && finish(null)}
        onBlur={() => finish(value.trim())}
      />
    </form>
  );
}

function ConversationRow({ convo, agent, active, onSelect }: { convo: ConversationSummary; agent: Agent | undefined; active: boolean; onSelect: () => void }) {
  const queryClient = useQueryClient();
  const setActive = useChat((s) => s.setActive);
  const [editing, setEditing] = useState<"title" | "folder" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const update = useMutation({
    mutationFn: (patch: { title?: string; pinned?: boolean; folder?: string | null }) => updateConversation(convo.id, patch),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: chatKeys.list }),
    onError: (err) => notify({ tone: "error", title: "Could not update the chat", description: err.message }),
  });
  const remove = useMutation({
    mutationFn: () => deleteConversation(convo.id),
    onSuccess: () => {
      if (active) setActive(null);
      queryClient.removeQueries({ queryKey: chatKeys.detail(convo.id) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.list });
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete the chat", description: err.message }),
  });

  if (editing) {
    return (
      <li className="convos__item convos__item--editing">
        {editing === "title" ? (
          <InlineName
            label="Chat title"
            initial={convo.title}
            maxLength={200}
            onDone={(next) => {
              setEditing(null);
              if (next && next !== convo.title) update.mutate({ title: next });
            }}
          />
        ) : (
          <InlineName
            label="Folder (empty for none)"
            initial={convo.folder ?? ""}
            maxLength={60}
            list="chat-folders"
            onDone={(next) => {
              setEditing(null);
              if (next !== null && next !== (convo.folder ?? "")) update.mutate({ folder: next || null });
            }}
          />
        )}
      </li>
    );
  }

  if (confirmDelete) {
    return (
      <li className="convos__item convos__item--confirm" role="group" aria-label={`Delete ${convo.title}?`}>
        <span>Delete this chat?</span>
        <IconButton label="Confirm delete" onClick={() => remove.mutate()} disabled={remove.isPending}>
          <Check size={14} />
        </IconButton>
        <IconButton label="Cancel delete" onClick={() => setConfirmDelete(false)}>
          <X size={14} />
        </IconButton>
      </li>
    );
  }

  return (
    <li className="convos__item" data-active={active || undefined}>
      <button type="button" className="convos__select" aria-current={active ? "true" : undefined} onClick={onSelect}>
        {agent && (
          <span role="img" aria-label={agent.name} title={agent.name} className="convos__agent">
            <AgentAvatar agent={agent} size={20} />
          </span>
        )}
        {convo.pinned && <Pin size={12} strokeWidth={2} className="convos__pin" aria-label="Pinned" />}
        <span className="convos__title">{convo.title}</span>
      </button>
      <div className="convos__actions">
        <IconButton label={convo.pinned ? "Unpin" : "Pin"} onClick={() => update.mutate({ pinned: !convo.pinned })}>
          {convo.pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </IconButton>
        <IconButton label="Rename" onClick={() => setEditing("title")}>
          <Pencil size={13} />
        </IconButton>
        <IconButton label="Move to folder" onClick={() => setEditing("folder")}>
          <FolderInput size={13} />
        </IconButton>
        <IconButton label="Delete" onClick={() => setConfirmDelete(true)}>
          <Trash2 size={13} />
        </IconButton>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------

function ChatView() {
  const activeId = useChat((s) => s.activeId);
  const canvas = useChat((s) => s.canvas);
  const setCanvas = useChat((s) => s.setCanvas);
  const [comparing, setComparing] = useState(false);
  const [counciling, setCounciling] = useState(false);
  const [editingInstructions, setEditingInstructions] = useState(false);
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: chatKeys.detail(activeId ?? ""),
    queryFn: () => getConversation(activeId ?? ""),
    enabled: !!activeId,
  });
  const agentId = activeId ? detail.data?.conversation.agentId : null;
  const agent = useAgents(!!agentId).data?.find((a) => a.id === agentId);

  if (comparing) {
    return (
      <section className="chat" aria-label="Compare models">
        <CompareView onClose={() => setComparing(false)} />
      </section>
    );
  }
  if (counciling) {
    return (
      <section className="chat" aria-label="AI Council">
        <CouncilView onClose={() => setCounciling(false)} />
      </section>
    );
  }

  const hasInstructions = !!detail.data?.conversation.instructions?.trim();

  const mainChat = (
    <section className="chat" aria-label="Conversation">
      <header className="chat__header">
        <h1 className="chat__title">{activeId ? (detail.data?.conversation.title ?? "") : "New chat"}</h1>
        <div className="chat__header-tools">
          {activeId && detail.data && <ProjectPicker conversationId={activeId} projectId={detail.data.conversation.projectId ?? null} />}
          {activeId && detail.data && !agent && (
            <Button
              size="sm"
              variant="ghost"
              icon={<SlidersHorizontal size={14} strokeWidth={1.6} />}
              aria-pressed={editingInstructions || hasInstructions}
              onClick={() => setEditingInstructions((v) => !v)}
              title="Custom system instructions for this conversation"
            >
              {hasInstructions ? "Instructions *" : "Instructions"}
            </Button>
          )}
          {activeId && detail.data && detail.data.messages.length > 0 && <ExportButtons detail={detail.data} />}
          <Button size="sm" variant="ghost" icon={<Users size={15} strokeWidth={1.6} />} onClick={() => setCounciling(true)} title="Multi-model Council with peer review and synthesis">
            Council
          </Button>
          <Button size="sm" variant="ghost" icon={<Columns3 size={15} strokeWidth={1.6} />} onClick={() => setComparing(true)}>
            Compare
          </Button>
          {/* An agent brings its own model and tools. */}
          {agent ? (
            <>
              {isNative() && <CompanionToggle agent={agent} />}
              <span className="chat__agent">
                <AgentAvatar agent={agent} size={24} /> {agent.name}
              </span>
            </>
          ) : (
            <ModelPicker />
          )}
        </div>
      </header>
      {editingInstructions && activeId && detail.data && !agent && (
        <InstructionsBar
          key={activeId}
          initial={detail.data.conversation.instructions ?? ""}
          onClose={() => setEditingInstructions(false)}
          onSave={async (instructions) => {
            await updateConversation(activeId, { instructions: instructions.trim() ? instructions.trim() : null });
            await queryClient.invalidateQueries({ queryKey: chatKeys.detail(activeId) });
            setEditingInstructions(false);
            notify({ tone: "success", title: instructions.trim() ? "Instructions saved" : "Instructions cleared" });
          }}
        />
      )}
      {activeId && detail.isPending ? (
        <div className="chat__state">
          <Spinner label="Loading conversation" />
        </div>
      ) : activeId && detail.isError ? (
        <div className="chat__state" role="alert">
          <p>Could not load this conversation: {detail.error.message}</p>
          <Button size="sm" onClick={() => void detail.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <Thread conversationId={activeId} messages={detail.data?.messages ?? []} agent={agent} />
      )}
      {agent && !!detail.data?.messages.length && <ChatStage agent={agent} />}
      <Composer
        conversationId={activeId}
        agent={agent}
        awaitingApproval={!!detail.data?.messages.some((m) => m.role === "assistant" && m.status === "awaiting_approval")}
      />
    </section>
  );

  if (!canvas) return mainChat;
  return (
    <div className="chat-split">
      {mainChat}
      <CanvasPane key={canvas.id} artifact={canvas} onClose={() => setCanvas(null)} />
    </div>
  );
}

function Thread({ conversationId, messages, agent }: { conversationId: string | null; messages: StoredMessage[]; agent: Agent | undefined }) {
  const queryClient = useQueryClient();
  const streaming = useChat((s) => (s.streaming && s.streaming.conversationId === conversationId ? s.streaming : null));
  const reply = useReply();
  const { mood } = useAgentMood();
  const end = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);

  useEffect(() => {
    if (pinnedToBottom.current) end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, streaming?.text]);

  if (agent && messages.length === 0 && !streaming) {
    return (
      <div className="chat__thread chat__thread--empty">
        <div className="chat__welcome">
          <AgentFace agent={agent} size={132} mood={mood} />
          <h2 className="chat__agent-name">{agent.name}</h2>
          <p>{agent.description}</p>
          <div className="agent-hero__templates" role="group" aria-label="Conversation starters">
            {agent.starters.map((s) => (
              <button key={s} type="button" className="agent-template" onClick={() => useChat.getState().setDraft(s)}>
                {s}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }
  if (!conversationId || (messages.length === 0 && !streaming)) {
    return (
      <div className="chat__thread chat__thread--empty">
        <div className="chat__welcome">
          <p className="page__eyebrow">PexVeth Chat</p>
          <h2>What are we working on?</h2>
          <p>Ask anything. Every reply shows which model answered, and any fallback is shown too.</p>
          <ul className="starters" aria-label="Starter prompts">
            {STARTERS.map((s) => (
              <li key={s.title}>
                <button type="button" className="starter" onClick={() => useChat.getState().setDraft(s.prompt)}>
                  <s.icon size={18} strokeWidth={1.6} aria-hidden className="starter__icon" />
                  <span className="starter__title">{s.title}</span>
                  <span className="starter__text">{s.prompt}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const branchFrom = async (messageId: string) => {
    try {
      const copy = await branchConversation(conversationId, messageId);
      await queryClient.invalidateQueries({ queryKey: chatKeys.list });
      useChat.getState().setActive(copy.id);
      notify({ tone: "success", title: "Branched into a new chat", description: "The original conversation is unchanged." });
    } catch (err) {
      notify({ tone: "error", title: "Could not branch", description: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <div
      className="chat__thread"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinnedToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
    >
      <ol className="chat__messages" aria-live="off">
        {visibleMessages(messages, streaming?.replacesFrom)
          .filter((m) => m.role !== "system" && m.role !== "tool")
          .map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              tools={m.toolCalls ? toolCardsFor(m, resultsAfter(messages, m)).map((t) => (streaming && t.state === "waiting" ? { ...t, state: "running" as const } : t)) : undefined}
              onBranch={!streaming && m.role === "assistant" ? () => void branchFrom(m.id) : undefined}
              onDecide={
                !streaming && m.status === "awaiting_approval"
                  ? (decisions) => {
                      const toolDecisions: Decision[] = decisions.map((d) => ({ ...d, call: m.toolCalls?.find((c) => c.id === d.id) }));
                      void reply(conversationId, { content: "", toolDecisions });
                    }
                  : undefined
              }
              onRegenerate={
                !streaming && m.id === lastAssistant?.id ? () => void reply(conversationId, { content: "", regenerateFrom: m.id }) : undefined
              }
              onEdit={!streaming && m.role === "user" ? (content) => void reply(conversationId, { content, editFrom: m.id }) : undefined}
            />
          ))}
        {streaming && (streaming.userText || streaming.userImages?.length) && !messages.some((m) => m.id === streaming.userMessageId) && (
          <li className="msg msg--user">
            {streaming.userImages?.length ? <MessageImages images={streaming.userImages} /> : null}
            {streaming.userText && <div className="msg__body">{streaming.userText}</div>}
          </li>
        )}
        {streaming && (
          <li className="msg msg--assistant" aria-busy="true">
            <p className="msg__meta">
              {streaming.modelName ?? "Choosing a model…"}
              {streaming.fallback && <span className="msg__fallback">fallback</span>}
              {streaming.retrying && <span className="muted"> · {streaming.retrying}</span>}
            </p>
            {streaming.sources && streaming.sources.length > 0 && (
              <p className="msg__sources">
                <FileText size={13} strokeWidth={1.6} aria-hidden /> Using project files: {streaming.sources.join(", ")}
              </p>
            )}
            {streaming.researching && (
              <p className="msg__sources" role="status">
                <Globe size={13} strokeWidth={1.6} aria-hidden /> {streaming.researching}…
              </p>
            )}
            {streaming.tools.length > 0 && <ToolCards calls={streaming.tools} busy />}
            {streaming.reasoning && <ThinkingTrace text={streaming.reasoning} active={!streaming.text && !streaming.error} />}
            {streaming.text ? <Markdown text={cited(streaming.text, streaming.citations)} /> : !streaming.error && !streaming.reasoning && <span className="typing" aria-label="Generating" />}
            {streaming.error && (
              <p className="msg__error" role="alert">
                <AlertTriangle size={14} /> {streaming.error.message}
              </p>
            )}
          </li>
        )}
      </ol>
      <div ref={end} />
    </div>
  );
}

/** Results of one message's tool calls. Call ids can repeat later in the chat, so only its own are used. */
function resultsAfter(messages: StoredMessage[], message: StoredMessage): Map<string, StoredMessage> {
  const rest = messages.slice(messages.indexOf(message) + 1);
  const end = rest.findIndex((m) => m.role !== "tool");
  return new Map(rest.slice(0, end < 0 ? undefined : end).map((m) => [m.toolCallId ?? "", m]));
}

/** Tool cards for a stored assistant message, with each call's stored result. */
export function toolCardsFor(message: StoredMessage, results: Map<string, StoredMessage>): ToolCardData[] {
  return (message.toolCalls ?? []).map((c) => {
    const r = results.get(c.id);
    const state: ToolCardData["state"] = !r
      ? message.status === "awaiting_approval" && c.needsApproval
        ? "waiting"
        : "error"
      : isDeclined(r.content)
        ? "declined"
        : r.errorCode
          ? "error"
          : "done";
    return { id: c.id, name: c.name, arguments: c.arguments, needsApproval: c.needsApproval, summary: c.summary, state, ...(r ? { result: r.content } : {}) };
  });
}

/** While an edit or regenerate streams, hide the message being replaced and everything after it. */
export function visibleMessages(messages: StoredMessage[], replacesFrom: string | undefined): StoredMessage[] {
  if (!replacesFrom) return messages;
  const i = messages.findIndex((m) => m.id === replacesFrom);
  return i < 0 ? messages : messages.slice(0, i);
}

function MessageItem({
  message,
  onRegenerate,
  onEdit,
  tools,
  onDecide,
  onBranch,
}: {
  message: StoredMessage;
  onRegenerate: (() => void) | undefined;
  onEdit?: ((content: string) => void) | undefined;
  tools?: ToolCardData[] | undefined;
  onDecide?: ((decisions: { id: string; approve: boolean }[]) => void) | undefined;
  onBranch?: (() => void) | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  if (message.role === "user") {
    if (editing) {
      const submit = () => {
        const next = draft.trim();
        if (!next || !onEdit) return;
        setEditing(false);
        onEdit(next);
      };
      return (
        <li className="msg msg--user msg--editing">
          <textarea
            className="input input--area msg__edit"
            aria-label="Edit message"
            autoFocus
            rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <div className="msg__edit-bar">
            <span className="muted">Replies after this message will be replaced.</span>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={!draft.trim() || draft.trim() === message.content} onClick={submit}>
              Save and resend
            </Button>
          </div>
        </li>
      );
    }
    return (
      <li className="msg msg--user">
        {message.images?.length ? <MessageImages images={message.images} /> : null}
        {message.content && <div className="msg__body pv-selectable">{message.content}</div>}
        {onEdit && (
          <button
            type="button"
            className="msg__action msg__edit-btn"
            onClick={() => {
              setDraft(message.content);
              setEditing(true);
            }}
          >
            <Pencil size={12} /> Edit
          </button>
        )}
      </li>
    );
  }
  const model = message.modelRef?.split(":").slice(1).join(":") ?? null;
  const tokens = message.outputTokens != null ? `${message.outputTokens} tokens` : null;
  const time = message.latencyMs != null ? `${(message.latencyMs / 1000).toFixed(1)}s` : null;
  return (
    <li className="msg msg--assistant">
      {model && <p className="msg__meta">{model}</p>}
      {tools && tools.length > 0 && <ToolCards calls={tools} onDecide={onDecide} />}
      {message.reasoning && <ThinkingTrace text={message.reasoning} />}
      {message.content && (
        <div className="pv-selectable">
          <Markdown text={cited(message.content, message.citations)} />
        </div>
      )}
      {message.images?.length ? <MessageImages images={message.images} made /> : null}
      {!!message.citations?.length && <Sources citations={message.citations} />}
      {message.status === "error" && (
        <p className="msg__error" role="status">
          <AlertTriangle size={14} /> This answer failed{message.errorCode ? ` (${message.errorCode.replace(/_/g, " ")})` : ""}.
        </p>
      )}
      {message.status === "cancelled" && <p className="msg__note">Stopped.</p>}
      <div className="msg__footer">
        {[tokens, time].filter(Boolean).join(" · ")}
        {onRegenerate && (
          <button type="button" className="msg__action" onClick={onRegenerate}>
            <RotateCcw size={12} /> Regenerate
          </button>
        )}
        {onBranch && message.status !== "awaiting_approval" && (
          <button type="button" className="msg__action" onClick={onBranch} title="Continue from here in a new chat; this one stays as it is">
            <GitBranch size={12} /> Branch
          </button>
        )}
      </div>
    </li>
  );
}

function Composer({ conversationId, agent, awaitingApproval = false }: { conversationId: string | null; agent: Agent | undefined; awaitingApproval?: boolean }) {
  const queryClient = useQueryClient();
  const setActive = useChat((s) => s.setActive);
  const modelRef = useChat((s) => s.modelRef);
  const streaming = useChat((s) => s.streaming);
  const reply = useReply();
  const text = useChat((s) => s.draft);
  const setText = useChat((s) => s.setDraft);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [starting, setStarting] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);

  const voice = useVoice((s) => s.phase);
  const speech = useQuery({ queryKey: VOICE_KEY, queryFn: voiceState, staleTime: 60_000 });
  useEffect(() => stopVoice, [conversationId]);
  const [images, setImages] = useState<string[]>([]);
  const addImages = async (files: File[]) => {
    const next = [...images];
    for (const file of files) {
      if (next.length >= CHAT_IMAGES_MAX) {
        notify({ tone: "warning", title: `At most ${CHAT_IMAGES_MAX} images per message` });
        break;
      }
      try {
        next.push(await readImage(file));
      } catch (err) {
        notify({ tone: "warning", title: "Could not add image", description: err instanceof Error ? err.message : String(err) });
      }
    }
    setImages(next);
  };

  const attach = async (files: FileList | null) => {
    if (!files) return;
    const all = Array.from(files);
    const pictures = all.filter(isSupportedImage);
    if (pictures.length) await addImages(pictures);
    const next = [...attachments];
    for (const file of all.filter((f) => !isSupportedImage(f))) {
      try {
        const a = await readAttachment(file);
        if (attachmentsSize([...next, a]) > MAX_ATTACHMENTS_CHARS) throw new Error("Attachments are too large in total. Remove one first.");
        next.push(a);
      } catch (err) {
        notify({ tone: "warning", title: "Could not attach file", description: err instanceof Error ? err.message : String(err) });
      }
    }
    setAttachments(next);
    if (picker.current) picker.current.value = "";
  };

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  useEffect(() => void area.current?.focus(), [conversationId]);
  useEffect(() => {
    const el = area.current;
    if (el && text && document.activeElement !== el) {
      el.focus();
      el.setSelectionRange(text.length, text.length);
    }
    // Runs when a starter replaces the draft from outside the textarea.
  }, [text]);

  const picture = usePicture();
  const makers = usePictureMakers(picture.on && !agent);
  const maker = makers.data?.find((m) => m.id === picture.maker) ?? makers.data?.[0];
  const [drawing, setDrawing] = useState<AbortController | null>(null);
  useEffect(() => () => drawing?.abort(), [drawing]);
  useEffect(
    () =>
      useImageToChange.subscribe(({ src }) => {
        if (!src) return;
        setImages([src]);
        usePicture.getState().set({ on: true });
        useImageToChange.setState({ src: null });
        area.current?.focus();
      }),
    [],
  );

  /** The words stay in the box until there is a picture, so nothing is lost if it fails or is stopped. */
  async function draw(prompt: string) {
    if (!maker || !prompt) return;
    const id = await ensureChat();
    if (!id) return;
    const controller = new AbortController();
    setDrawing(controller);
    try {
      await makePicture(id, prompt, { maker: maker.id, shape: maker.shapes ? picture.shape : "square", ...(images[0] ? { source: images[0] } : {}), signal: controller.signal });
      setText("");
      setImages([]);
      await Promise.all([queryClient.invalidateQueries({ queryKey: chatKeys.detail(id) }), queryClient.invalidateQueries({ queryKey: chatKeys.list })]);
    } catch (err) {
      if (!controller.signal.aborted) notify({ tone: "error", title: "No picture was made", description: err instanceof Error ? err.message : String(err) });
    } finally {
      setDrawing(null);
    }
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const typed = text.trim();
    if (picture.on && !agent) {
      if (!drawing && !streaming && !starting) await draw(typed);
      return;
    }
    if ((!typed && attachments.length === 0 && images.length === 0) || streaming || starting) return;
    const content = attachments.length ? composeMessage(typed || "Please review the attached file.", attachments) : typed;
    const id = await ensureChat();
    if (!id) return;
    const sent = images;
    setText("");
    setAttachments([]);
    setImages([]);
    await reply(id, { content, ...(sent.length ? { images: sent } : {}) });
  }

  /** Sends one spoken message and returns the answer, for reading aloud. */
  async function say(content: string): Promise<string> {
    const id = await ensureChat();
    if (!id) return "";
    await reply(id, { content });
    const last = queryClient.getQueryData<ConversationDetail>(chatKeys.detail(id))?.messages.at(-1);
    if (last?.status === "awaiting_approval") return "I need your approval on screen first.";
    return last?.role === "assistant" ? last.content : "";
  }

  async function ensureChat(): Promise<string | null> {
    let id = conversationId;
    if (!id) {
      setStarting(true);
      try {
        const c = await createConversation(modelRef === "auto" ? undefined : modelRef);
        addToList(queryClient, c);
        setActive(c.id);
        id = c.id;
      } catch (err) {
        notify({ tone: "error", title: "Could not start a chat", description: err instanceof Error ? err.message : undefined });
        return null;
      } finally {
        setStarting(false);
      }
    }
    return id;
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const drawMode = picture.on && !agent;
  const busy = !!streaming || starting || awaitingApproval || !!drawing;
  return (
    <form className="composer" onSubmit={(e) => void send(e)}>
      {images.length > 0 && (
        <ul className="composer__images" aria-label="Attached images">
          {images.map((src, i) => (
            <li key={i} className="composer__image">
              <img src={src} alt={`Attached image ${i + 1}`} />
              <IconButton label={`Remove image ${i + 1}`} onClick={() => setImages(images.filter((_, j) => j !== i))}>
                <X size={12} strokeWidth={1.75} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {awaitingApproval && (
        <p className="composer__notice" role="status">
          The assistant is waiting for you to approve or deny a request above.
        </p>
      )}
      {attachments.length > 0 && (
        <ul className="composer__files" aria-label="Attached files">
          {attachments.map((a, i) => (
            <li key={`${a.name}-${i}`} className="composer__file">
              <FileText size={13} strokeWidth={1.6} aria-hidden />
              <span>{a.name}</span>
              <IconButton label={`Remove ${a.name}`} onClick={() => setAttachments(attachments.filter((_, j) => j !== i))}>
                <X size={12} strokeWidth={1.75} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {drawMode && <PictureBar hasSource={images.length > 0} />}
      {drawing && (
        <p className="composer__notice composer__notice--calm" role="status">
          Making your picture. This can take a few minutes on this PC.
        </p>
      )}
      <div className="composer__box">
        <textarea
          ref={area}
          className="composer__input"
          rows={1}
          placeholder={drawMode ? "Describe the picture" : `Message ${agent?.name ?? "PexVeth"}`}
          aria-label="Message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files).filter(isSupportedImage);
            if (pasted.length) {
              e.preventDefault();
              void addImages(pasted);
            }
          }}
        />
        <input ref={picker} type="file" multiple hidden onChange={(e) => void attach(e.target.files)} />
        <IconButton label="Attach files or images" className="composer__attach" disabled={busy} onClick={() => picker.current?.click()}>
          <Paperclip size={15} strokeWidth={1.75} />
        </IconButton>
        <IconButton label="Add images" className="composer__attach" disabled={busy || images.length >= CHAT_IMAGES_MAX} onClick={() => imagePicker.current?.click()}>
          <ImagePlus size={15} strokeWidth={1.75} />
        </IconButton>
        <input
          ref={imagePicker}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => {
            void addImages(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <ServerPicker
          disabled={busy}
          onText={(name, body) => {
            if (attachmentsSize(attachments) + body.length > MAX_ATTACHMENTS_CHARS) notify({ tone: "error", title: "Too much for one message", description: "Remove a file first." });
            else setAttachments([...attachments, { name, text: body }]);
          }}
          onPrompt={(body) => {
            setText(text.trim() ? `${text.trimEnd()}\n\n${body}` : body);
            area.current?.focus();
          }}
        />
        <SkillPicker disabled={busy} />
        {!agent && (
          <button
            type="button"
            className="composer__tools"
            aria-pressed={picture.on}
            title={picture.on ? "Picture on: your next message describes a picture to make" : "Make a picture from words"}
            disabled={!!drawing}
            onClick={() => picture.set({ on: !picture.on })}
          >
            <Palette size={14} strokeWidth={1.75} aria-hidden /> Picture
          </button>
        )}
        {!agent && !drawMode && <ToolsToggle />}
        {!agent && !drawMode && <ResearchToggle />}
        {!agent && !drawMode && <DeepResearchToggle />}
        {!agent && !drawMode && <VerifyToggle />}
        {!agent && !drawMode && <EffortSelect />}
        <IconButton
          label={voice === "off" ? `Talk${speech.data?.uses === "local" ? " (your voice stays on this PC)" : speech.data?.uses === "groq" ? " (your voice goes to Groq to be transcribed)" : ""}` : "Stop talking"}
          className="composer__attach composer__voice"
          aria-pressed={voice !== "off"}
          data-phase={voice}
          disabled={voice === "off" && busy}
          onClick={() => (voice === "off" ? void startVoice(say) : stopVoice())}
        >
          {voice === "off" ? <Mic size={16} strokeWidth={1.75} /> : <MicOff size={16} strokeWidth={1.75} />}
        </IconButton>
        {streaming || drawing ? (
          <IconButton label="Stop generating" className="composer__send composer__send--stop" onClick={() => (streaming?.controller ?? drawing)?.abort()}>
            <Square size={13} fill="currentColor" />
          </IconButton>
        ) : (
          <IconButton label="Send message" type="submit" className="composer__send" disabled={(drawMode ? !text.trim() || !maker : !text.trim() && attachments.length === 0 && images.length === 0) || busy}>
            <ArrowUp size={16} strokeWidth={2} />
          </IconButton>
        )}
      </div>
      <p className="composer__hint">Enter to send · Shift+Enter for a new line · Answers can be wrong; check important facts.</p>
    </form>
  );
}

/** The agent, living above the message box. Empty while it is out on the desktop. */
function ChatStage({ agent }: { agent: Agent }) {
  const { mood } = useAgentMood();
  const out = useDesktop((s) => s.companion?.id === agent.id);
  return <Stage className="stage--chat" size={50} mood={mood} agents={out ? [] : [agent]} />;
}

/** Puts the agent on the desktop, outside the PexVeth window, or brings it back. */
function CompanionToggle({ agent }: { agent: Agent }) {
  const out = useDesktop((s) => s.companion?.id === agent.id);
  return (
    <IconButton label={out ? `Bring ${agent.name} back` : `Let ${agent.name} out on the desktop`} aria-pressed={out} onClick={() => void (out ? hideCompanion() : showCompanion(agent))}>
      <PictureInPicture2 size={16} strokeWidth={1.6} />
    </IconButton>
  );
}

/** Copy or download the conversation as Markdown. */
function ExportButtons({ detail }: { detail: ConversationDetail }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(conversationToMarkdown(detail));
      notify({ tone: "success", title: "Conversation copied as Markdown" });
    } catch {
      notify({ tone: "error", title: "Could not copy", description: "Clipboard access was refused." });
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([conversationToMarkdown(detail)], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFileName(detail.conversation.title);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <>
      <IconButton label="Copy conversation as Markdown" onClick={() => void copy()}>
        <ClipboardCopy size={16} strokeWidth={1.6} />
      </IconButton>
      <IconButton label="Download conversation (.md)" onClick={download}>
        <Download size={16} strokeWidth={1.6} />
      </IconButton>
    </>
  );
}

/** Agent mode switch: when on, the assistant may use PexVeth's tools (web fetches still ask first). */
function ToolsToggle() {
  const on = useChat((s) => s.toolsEnabled);
  const set = useChat((s) => s.setToolsEnabled);
  return (
    <button
      type="button"
      className="composer__tools"
      aria-pressed={on}
      title={on ? "Tools on: the assistant can search your chats, calculate, check the time, read projects, and ask to fetch web pages" : "Turn on tools"}
      onClick={() => set(!on)}
    >
      <Wrench size={14} strokeWidth={1.75} aria-hidden /> Tools
    </button>
  );
}

/** Web research: search, read pages, answer with numbered sources. */
function ResearchToggle() {
  const on = useChat((s) => s.researchEnabled);
  const set = useChat((s) => s.setResearchEnabled);
  return (
    <button
      type="button"
      className="composer__tools"
      aria-pressed={on}
      title={on ? "Research on: each message is searched on the web, up to six pages are read without asking, and the answer cites them" : "Search the web and cite sources"}
      onClick={() => set(!on)}
    >
      <Globe size={14} strokeWidth={1.75} aria-hidden /> Research
    </button>
  );
}

/** Multi-round deep research across up to 14 sources. */
function DeepResearchToggle() {
  const on = useChat((s) => s.deepResearchEnabled);
  const set = useChat((s) => s.setDeepResearchEnabled);
  return (
    <button
      type="button"
      className="composer__tools"
      aria-pressed={on}
      title={on ? "Deep Research on: runs two search rounds across up to 14 pages for comprehensive synthesis" : "Enable multi-round Deep Research"}
      onClick={() => set(!on)}
    >
      <Sparkles size={14} strokeWidth={1.75} aria-hidden /> Deep
    </button>
  );
}

/** Multi-pass adversarial critique & refinement before finalizing the reply. */
function VerifyToggle() {
  const on = useChat((s) => s.verifyEnabled);
  const set = useChat((s) => s.setVerifyEnabled);
  return (
    <button
      type="button"
      className="composer__tools"
      aria-pressed={on}
      title={on ? "Verify on: drafts an answer, runs an adversarial critique pass, then streams the refined answer" : "Enable Verify & Refine self-critique"}
      onClick={() => set(!on)}
    >
      <ShieldCheck size={14} strokeWidth={1.75} aria-hidden /> Verify
    </button>
  );
}

/** Optional reasoning effort selector for thinking models. */
function EffortSelect() {
  const effort = useChat((s) => s.reasoningEffort);
  const setEffort = useChat((s) => s.setReasoningEffort);
  return (
    <select
      className="composer__effort"
      aria-label="Reasoning effort"
      title="Reasoning depth for thinking models"
      value={effort ?? ""}
      onChange={(e) => setEffort((e.target.value || undefined) as "low" | "medium" | "high" | undefined)}
    >
      <option value="">Thinking: Auto</option>
      <option value="low">Think: Low</option>
      <option value="medium">Think: Med</option>
      <option value="high">Think: High</option>
    </select>
  );
}

/** Collapsible chain-of-thought block for reasoning models. */
function ThinkingTrace({ text, active = false }: { text: string; active?: boolean }) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return (
    <details className="msg__thinking" open={active || undefined}>
      <summary className="msg__thinking-summary">
        <Brain size={13} strokeWidth={1.75} aria-hidden />
        <span>{active ? "Thinking…" : `Thought process (${words} words)`}</span>
      </summary>
      <pre className="msg__thinking-body pv-selectable">{text}</pre>
    </details>
  );
}

/** Inline editor for per-conversation system instructions. */
function InstructionsBar({ initial, onSave, onClose }: { initial: string; onSave: (text: string) => Promise<void>; onClose: () => void }) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  return (
    <form
      className="chat__instructions"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
          await onSave(value);
        } finally {
          setSaving(false);
        }
      }}
    >
      <label className="sr-only" htmlFor="chat-instructions-input">
        Custom instructions for this chat
      </label>
      <textarea
        id="chat-instructions-input"
        className="input input--area"
        rows={2}
        maxLength={20_000}
        placeholder="Custom system instructions for this chat (tone, role, constraints)…"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="button-row">
        <Button size="sm" variant="primary" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save instructions"}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}

type Citations = { n: number; title: string; url: string }[] | null | undefined;

/** Turns [2] into a link to source 2. Numbers the model made up stay plain text. */
export function cited(text: string, citations: Citations): string {
  if (!citations?.length) return text;
  return text.replace(/\[(\d{1,2})\](?!\()/g, (whole, n: string) => {
    const source = citations.find((c) => c.n === Number(n));
    return source ? `[[${n}]](${source.url})` : whole;
  });
}

function Sources({ citations }: { citations: NonNullable<Citations> }) {
  return (
    <ol className="msg__citations" aria-label="Sources">
      {citations.map((c) => (
        <li key={c.n} value={c.n}>
          <a href={c.url} target="_blank" rel="noreferrer noopener">
            {c.title}
          </a>{" "}
          <span className="muted">{new URL(c.url).hostname}</span>
        </li>
      ))}
    </ol>
  );
}

/** Hands a finished picture to the message box, to be changed. */
const useImageToChange = create<{ src: string | null }>()(() => ({ src: null }));

/** Thumbnails of a message's images; click one to see it full size. `made` ones can be saved and changed. */
function MessageImages({ images, made = false }: { images: string[]; made?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <div className={cx("msg__images", made && "msg__images--made")}>
        {images.map((src, i) => (
          <button key={i} type="button" className="msg__image" onClick={() => setOpen(src)} aria-label={`View image ${i + 1}`}>
            <img src={src} alt={`Image ${i + 1}`} />
          </button>
        ))}
      </div>
      {made && (
        <div className="msg__footer">
          <button type="button" className="msg__action" onClick={() => savePicture(images[0]!)}>
            <Download size={12} /> Save picture
          </button>
          <button type="button" className="msg__action" onClick={() => useImageToChange.setState({ src: images[0]! })} title="Describe what to change, with a maker that can edit pictures">
            <Pencil size={12} /> Change it
          </button>
        </div>
      )}
      {open && (
        <div className="pv-dialog-scrim" onMouseDown={() => setOpen(null)} role="dialog" aria-modal="true" aria-label="Image">
          <img className="lightbox" src={open} alt="Full size" />
        </div>
      )}
    </>
  );
}
