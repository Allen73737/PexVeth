import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Clock, MessageSquare, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import type { Agent, AgentInput } from "@pexveth/api-contracts";
import { Button, Dialog, EmptyState, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { useSession } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { chatKeys } from "../chat/api";
import { agentKeys, deleteAgent, draftAgent, startAgentChat, useAgents } from "./api";
import { AgentAvatar } from "./Avatar";
import { AgentEditor } from "./Editor";
import { AgentFace } from "./Face";
import { AGENT_TEMPLATES, BLANK_AGENT } from "./templates";

const when = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

export function MyAgents() {
  const status = useSession((s) => s.status);
  const [auth, setAuth] = useState(false);
  if (status === "restoring") return <Spinner label="Restoring session" />;
  if (status !== "signed_in") {
    return (
      <div className="chat-empty">
        <EmptyState
          icon={<Sparkles size={28} strokeWidth={1.5} />}
          title="Sign in to make your own agents"
          actions={
            <Button variant="primary" onClick={() => setAuth(true)}>
              Sign in
            </Button>
          }
        >
          Describe who you need, and PexVeth builds an agent with its own personality, tools and memory.
        </EmptyState>
        <AuthDialog open={auth} mode="sign_in" onClose={() => setAuth(false)} />
      </div>
    );
  }
  return <AgentLibrary />;
}

function AgentLibrary() {
  const queryClient = useQueryClient();
  const agents = useAgents();
  const [idea, setIdea] = useState("");
  const [editing, setEditing] = useState<{ agent: Agent | null; initial: AgentInput } | null>(null);
  const [confirm, setConfirm] = useState<Agent | null>(null);

  const draft = useMutation({
    mutationFn: draftAgent,
    onSuccess: (d) => setEditing({ agent: null, initial: { ...BLANK_AGENT, ...d } }),
  });
  const remove = useMutation({
    mutationFn: (a: Agent) => deleteAgent(a.id),
    onSuccess: async (_r, a) => {
      setConfirm(null);
      notify({ tone: "success", title: `${a.name} deleted`, description: "Your chats with it are still in Chat." });
      await Promise.all([queryClient.invalidateQueries({ queryKey: agentKeys.list }), queryClient.invalidateQueries({ queryKey: chatKeys.list })]);
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete the agent", description: err.message }),
  });

  const submit = (e: FormEvent | React.KeyboardEvent) => {
    e.preventDefault();
    if (idea.trim().length >= 3 && !draft.isPending) draft.mutate(idea.trim());
  };

  return (
    <div className="hub">
      <section className="agent-hero" aria-labelledby="agents-title">
        <h1 id="agents-title" className="agent-hero__title">
          Who do you need?
        </h1>
        <p className="agent-hero__lede">Describe an agent in a sentence. You review everything before it is saved.</p>
        <form className="agent-hero__form" onSubmit={submit}>
          <textarea
            className="agent-hero__input"
            rows={2}
            maxLength={2000}
            aria-label="Describe your agent"
            placeholder="A calm chef who plans quick dinners and remembers what my family won't eat"
            value={idea}
            disabled={draft.isPending}
            onChange={(e) => setIdea(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && submit(e)}
          />
          <Button type="submit" variant="primary" icon={<Sparkles size={15} strokeWidth={1.9} />} disabled={idea.trim().length < 3 || draft.isPending}>
            {draft.isPending ? "Designing…" : "Create agent"}
          </Button>
        </form>
        {draft.isError && (
          <p className="auth__error" role="alert">
            {draft.error.message}
          </p>
        )}
        <div className="agent-hero__templates" role="group" aria-label="Templates">
          {AGENT_TEMPLATES.map((t) => (
            <button key={t.name} type="button" className="agent-template" title={t.description} onClick={() => setEditing({ agent: null, initial: t })}>
              <AgentAvatar agent={t} size={24} /> {t.name}
            </button>
          ))}
          <button type="button" className="agent-template" onClick={() => setEditing({ agent: null, initial: BLANK_AGENT })}>
            <Plus size={15} aria-hidden /> Start from blank
          </button>
        </div>
      </section>

      {agents.isPending ? (
        <Spinner label="Loading agents" />
      ) : agents.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load your agents: {agents.error.message}
        </div>
      ) : (
        agents.data.length > 0 && (
          <section aria-labelledby="my-agents">
            <h2 id="my-agents" className="panel__title agent-list__title">
              Your agents
            </h2>
            <ul className="project-grid" aria-label="Your agents">
              {agents.data.map((a) => (
                <li key={a.id}>
                  <article className="project-card skill-card agent-card" data-color={a.color}>
                    <div className="skill-card__top">
                      <AgentFace agent={a} size={76} />
                      <span className="skill-card__actions">
                        <IconButton label={`Edit ${a.name}`} onClick={() => setEditing({ agent: a, initial: a })}>
                          <Pencil size={15} strokeWidth={1.6} />
                        </IconButton>
                        <IconButton label={`Delete ${a.name}`} onClick={() => setConfirm(a)}>
                          <Trash2 size={15} strokeWidth={1.6} />
                        </IconButton>
                      </span>
                    </div>
                    <h3 className="project-card__name">{a.name}</h3>
                    <p className="project-card__desc">{a.description || a.instructions}</p>
                    <div className="skill-card__foot">
                      <span className="muted agent-card__routine">
                        {a.routine && (
                          <>
                            <Clock size={13} aria-hidden /> Next run {when.format(new Date(a.routine.nextAt))}
                          </>
                        )}
                      </span>
                      <Button size="sm" variant="primary" icon={<MessageSquare size={13} strokeWidth={2} />} aria-label={`Chat with ${a.name}`} onClick={() => void startAgentChat(a, queryClient)}>
                        Chat
                      </Button>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          </section>
        )
      )}

      <Dialog open={editing !== null} onClose={() => setEditing(null)} label={editing?.agent ? `Edit ${editing.agent.name}` : "New agent"}>
        {editing && (
          <AgentEditor
            agent={editing.agent}
            initial={editing.initial}
            onClose={() => setEditing(null)}
            onSaved={() => {
              if (!editing.agent) setIdea("");
              setEditing(null);
            }}
          />
        )}
      </Dialog>
      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} label="Delete agent">
        {confirm && (
          <div className="auth">
            <h2 className="auth__title">Delete {confirm.name}?</h2>
            <p className="auth__subtitle">Its settings, memory and routine are deleted for good. Your chats with it stay in Chat.</p>
            <div className="button-row">
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(confirm)}>
                Delete agent
              </Button>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
