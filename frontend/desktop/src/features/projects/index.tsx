import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FolderKanban, MessageSquarePlus, MessagesSquare, Plus, Trash2 } from "lucide-react";
import { PROJECT_INSTRUCTIONS_MAX, type Project } from "@pexveth/api-contracts";
import { Button, Dialog, EmptyState, Spinner } from "@pexveth/shared-ui";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { useSession } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { chatKeys, createConversation } from "../chat/api";
import { useChat } from "../chat/store";
import { Knowledge } from "./Knowledge";
import { Meaning } from "./Meaning";
import { createProject, deleteProject, listProjectConversations, listProjects, projectKeys, updateProject } from "./api";

const relative = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString();
};

/** Opens a chat in the Chat workspace. */
function openChat(id: string) {
  useChat.getState().setActive(id);
  useLayout.getState().setActiveWorkspace("chat");
}

export default function ProjectsWorkspace() {
  const status = useSession((s) => s.status);
  const [auth, setAuth] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  if (status === "restoring") {
    return (
      <div className="chat-empty">
        <Spinner label="Restoring session" />
      </div>
    );
  }
  if (status !== "signed_in") {
    return (
      <div className="chat-empty">
        <EmptyState
          icon={<FolderKanban size={28} strokeWidth={1.5} />}
          title="Sign in to use Projects"
          actions={
            <Button variant="primary" onClick={() => setAuth(true)}>
              Sign in
            </Button>
          }
        >
          Group related chats and give them shared instructions, such as your stack, tone or constraints.
        </EmptyState>
        <AuthDialog open={auth} mode="sign_in" onClose={() => setAuth(false)} />
      </div>
    );
  }
  return openId ? <ProjectDetail id={openId} onBack={() => setOpenId(null)} /> : <ProjectGrid onOpen={setOpenId} />;
}

function ProjectGrid({ onOpen }: { onOpen: (id: string) => void }) {
  const projects = useQuery({ queryKey: projectKeys.list, queryFn: listProjects });
  const [creating, setCreating] = useState(false);

  return (
    <div className="hub projects">
      <header className="projects__head">
        <div>
          <h1 className="hub__title">Projects</h1>
          <p className="hub__lede">
            A project groups related chats and gives them shared instructions. Every reply in a project's chats follows
            its instructions.
          </p>
        </div>
        <Button variant="primary" icon={<Plus size={15} strokeWidth={2} />} onClick={() => setCreating(true)}>
          New project
        </Button>
      </header>

      {projects.isPending ? (
        <Spinner label="Loading projects" />
      ) : projects.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load projects: {projects.error.message}{" "}
          <Button size="sm" onClick={() => void projects.refetch()}>
            Retry
          </Button>
        </div>
      ) : projects.data.length === 0 ? (
        <EmptyState
          icon={<FolderKanban size={28} strokeWidth={1.5} />}
          title="No projects yet"
          actions={
            <Button variant="primary" icon={<Plus size={15} strokeWidth={2} />} onClick={() => setCreating(true)}>
              Create your first project
            </Button>
          }
        >
          For example, “Company website” with the instruction “We use Next.js and Tailwind; answer with TypeScript.”
        </EmptyState>
      ) : (
        <ul className="project-grid" aria-label="Projects">
          {projects.data.map((p) => (
            <li key={p.id}>
              <button type="button" className="project-card" onClick={() => onOpen(p.id)}>
                <span className="project-card__icon" aria-hidden>
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="project-card__name">{p.name}</span>
                <span className="project-card__desc">{p.description || "No description"}</span>
                <span className="project-card__meta">
                  <MessagesSquare size={13} strokeWidth={1.6} aria-hidden /> {p.conversationCount} chat{p.conversationCount === 1 ? "" : "s"}
                  <span aria-hidden>·</span> updated {relative(p.updatedAt)}
                  {p.instructions && <span className="badge">Instructions</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} onCreated={(p) => onOpen(p.id)} />
    </div>
  );
}

function CreateProjectDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (p: Project) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const create = useMutation({
    mutationFn: () => createProject({ name, description, instructions }),
    onSuccess: async (p) => {
      await queryClient.invalidateQueries({ queryKey: projectKeys.list });
      notify({ tone: "success", title: `Created ${p.name}` });
      setName("");
      setDescription("");
      setInstructions("");
      onClose();
      onCreated(p);
    },
    onError: (err) => notify({ tone: "error", title: "Could not create the project", description: err.message }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };

  return (
    <Dialog open={open} onClose={onClose} label="Create project">
      <form className="auth" onSubmit={submit}>
        <h2 className="auth__title">New project</h2>
        <p className="auth__subtitle">Instructions are sent with every reply in this project's chats.</p>
        <div className="field">
          <label className="field__label" htmlFor="project-name">
            Name
          </label>
          <input id="project-name" className="input" autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="project-desc">
            Description <span className="field__optional">optional</span>
          </label>
          <input id="project-desc" className="input" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="project-instr">
            Instructions <span className="field__optional">optional</span>
          </label>
          <textarea
            id="project-instr"
            className="input input--area"
            rows={5}
            maxLength={PROJECT_INSTRUCTIONS_MAX}
            placeholder="e.g. We use React 19 and TypeScript. Prefer small, tested functions."
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </div>
        <div className="button-row">
          <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
            {create.isPending ? "Creating…" : "Create project"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ProjectDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: projectKeys.list, queryFn: listProjects });
  const chats = useQuery({ queryKey: projectKeys.chats(id), queryFn: () => listProjectConversations(id) });
  const project = projects.data?.find((p) => p.id === id);
  const [form, setForm] = useState({ name: "", description: "", instructions: "" });
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (project) setForm({ name: project.name, description: project.description, instructions: project.instructions });
  }, [project]);

  const dirty = !!project && (form.name !== project.name || form.description !== project.description || form.instructions !== project.instructions);

  const save = useMutation({
    mutationFn: () => updateProject(id, { name: form.name, description: form.description, instructions: form.instructions }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: projectKeys.list });
      notify({ tone: "success", title: "Project saved" });
    },
    onError: (err) => notify({ tone: "error", title: "Could not save", description: err.message }),
  });

  const remove = useMutation({
    mutationFn: () => deleteProject(id),
    onSuccess: async () => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: projectKeys.list }), queryClient.invalidateQueries({ queryKey: chatKeys.list })]);
      notify({ tone: "success", title: "Project deleted. Its chats are still in Chat." });
      onBack();
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete", description: err.message }),
  });

  const newChat = useMutation({
    mutationFn: () => createConversation(undefined, id),
    onSuccess: async (c) => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: chatKeys.list }), queryClient.invalidateQueries({ queryKey: projectKeys.list })]);
      openChat(c.id);
    },
    onError: (err) => notify({ tone: "error", title: "Could not start a chat", description: err.message }),
  });

  if (projects.isPending) return <Spinner label="Loading project" />;
  if (!project) {
    return (
      <div className="hub">
        <p className="muted">This project no longer exists.</p>
        <Button onClick={onBack}>Back to projects</Button>
      </div>
    );
  }

  return (
    <div className="hub projects">
      <button type="button" className="projects__back" onClick={onBack}>
        <ArrowLeft size={14} strokeWidth={1.75} aria-hidden /> All projects
      </button>
      <header className="projects__head">
        <div className="projects__title-row">
          <span className="project-card__icon project-card__icon--lg" aria-hidden>
            {project.name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <h1 className="hub__title">{project.name}</h1>
            <p className="hub__lede">{project.description || "No description"}</p>
          </div>
        </div>
        <Button variant="primary" icon={<MessageSquarePlus size={15} strokeWidth={1.75} />} disabled={newChat.isPending} onClick={() => newChat.mutate()}>
          New chat in project
        </Button>
      </header>

      <div className="projects__layout">
        <section className="hub__panel" aria-labelledby="project-settings">
          <h2 id="project-settings" className="settings__subtitle">
            Details and instructions
          </h2>
          <form
            className="projects__form"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty && form.name.trim()) save.mutate();
            }}
          >
            <div className="field">
              <label className="field__label" htmlFor="p-name">
                Name
              </label>
              <input id="p-name" className="input" maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="p-desc">
                Description
              </label>
              <input id="p-desc" className="input" maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="p-instr">
                Instructions
              </label>
              <textarea
                id="p-instr"
                className="input input--area"
                rows={8}
                maxLength={PROJECT_INSTRUCTIONS_MAX}
                placeholder="Sent as the first system message of every reply in this project's chats."
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
              />
              <p className="field__hint">
                {form.instructions.length.toLocaleString()} / {PROJECT_INSTRUCTIONS_MAX.toLocaleString()} characters
              </p>
            </div>
            <div className="button-row">
              <Button type="submit" variant="primary" disabled={!dirty || !form.name.trim() || save.isPending}>
                {save.isPending ? "Saving…" : "Save changes"}
              </Button>
              {dirty && (
                <Button variant="ghost" onClick={() => setForm({ name: project.name, description: project.description, instructions: project.instructions })}>
                  Discard
                </Button>
              )}
              <span className="projects__spacer" />
              <Button variant="danger" icon={<Trash2 size={14} strokeWidth={1.75} />} onClick={() => setConfirmDelete(true)}>
                Delete project
              </Button>
            </div>
          </form>
        </section>

        <section className="hub__panel" aria-labelledby="project-chats">
          <h2 id="project-chats" className="settings__subtitle">
            Chats ({chats.data?.length ?? 0})
          </h2>
          {chats.isPending ? (
            <Spinner label="Loading chats" />
          ) : chats.isError ? (
            <p className="callout callout--error">{chats.error.message}</p>
          ) : chats.data.length === 0 ? (
            <p className="muted projects__none">No chats yet. Start one, or move an existing chat here from its header in Chat.</p>
          ) : (
            <ul className="projects__chats">
              {chats.data.map((c) => (
                <li key={c.id}>
                  <button type="button" className="projects__chat" onClick={() => openChat(c.id)}>
                    <MessagesSquare size={15} strokeWidth={1.6} aria-hidden />
                    <span className="projects__chat-title">{c.title}</span>
                    <span className="projects__chat-time">{relative(c.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <Meaning project={project} />
      <Knowledge projectId={project.id} />

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} label="Delete project">
        <div className="auth">
          <h2 className="auth__title">Delete {project.name}?</h2>
          <p className="auth__subtitle">
            The project and its instructions are deleted. Its {project.conversationCount} chat{project.conversationCount === 1 ? "" : "s"} stay in Chat,
            outside any project.
          </p>
          <div className="button-row">
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete project
            </Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
