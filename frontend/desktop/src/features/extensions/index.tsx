import { useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Pencil, Play, Plus, Search, Sparkles, Trash2, Upload, Wand2 } from "lucide-react";
import { SKILL_TEMPLATE_MAX, skillVariables, type Skill } from "@pexveth/api-contracts";
import { Button, Dialog, EmptyState, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { useSession } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { createSkill, deleteSkill, listSkills, skillKeys, STARTER_SKILLS, updateSkill } from "./api";
import { McpPanel } from "./Mcp";
import { SkillRunner } from "./SkillRunner";
import { exportSkills, parseSkillFile, planImport, skillFileName, type ImportStep } from "./transfer";

type PendingImport = { file: string; steps: ImportStep[]; invalid: number };

/** Extensions → Skills: reusable prompt templates with {{variables}}. */
export default function ExtensionsWorkspace() {
  const status = useSession((s) => s.status);
  const [auth, setAuth] = useState(false);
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
          icon={<Wand2 size={28} strokeWidth={1.5} />}
          title="Sign in to build your skill library"
          actions={
            <Button variant="primary" onClick={() => setAuth(true)}>
              Sign in
            </Button>
          }
        >
          Skills are reusable prompts with fill-in fields, such as a code review, a test writer or a commit message.
        </EmptyState>
        <AuthDialog open={auth} mode="sign_in" onClose={() => setAuth(false)} />
      </div>
    );
  }
  return <ExtensionsTabs />;
}

type Tab = "skills" | "mcp";

function ExtensionsTabs() {
  const [tab, setTab] = useState<Tab>("skills");
  const tabs: { id: Tab; label: string }[] = [
    { id: "skills", label: "Skills" },
    { id: "mcp", label: "MCP servers" },
  ];
  return (
    <div className="extensions">
      <div className="segmented extensions__tabs" role="tablist" aria-label="Extensions">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`ext-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`ext-panel-${t.id}`}
            className="segmented__item"
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`ext-panel-${tab}`} aria-labelledby={`ext-tab-${tab}`}>
        {tab === "skills" ? (
          <SkillLibrary />
        ) : (
          <div className="hub">
            <McpPanel />
          </div>
        )}
      </div>
    </div>
  );
}

function SkillLibrary() {
  const queryClient = useQueryClient();
  const skills = useQuery({ queryKey: skillKeys.list, queryFn: listSkills });
  const [editing, setEditing] = useState<Skill | "new" | null>(null);
  const [running, setRunning] = useState<Skill | null>(null);
  const [confirm, setConfirm] = useState<Skill | null>(null);
  const [filter, setFilter] = useState("");
  const [pending, setPending] = useState<PendingImport | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (skills.data ?? []).filter((s) => !q || `${s.name} ${s.description} ${s.template}`.toLowerCase().includes(q));
  }, [skills.data, filter]);

  const addStarters = useMutation({
    mutationFn: async () => {
      const existing = new Set((skills.data ?? []).map((s) => s.name));
      for (const s of STARTER_SKILLS) if (!existing.has(s.name)) await createSkill(s);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: skillKeys.list });
      notify({ tone: "success", title: "Starter skills added", description: "Edit them to match how you work." });
    },
    onError: (err) => notify({ tone: "error", title: "Could not add starter skills", description: err.message }),
  });

  const download = () => {
    const list = shown;
    const url = URL.createObjectURL(new Blob([exportSkills(list)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = skillFileName(list.length);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify({ tone: "success", title: `Exported ${list.length} skill${list.length === 1 ? "" : "s"}`, description: "Only names, descriptions and templates are included." });
  };

  const choose = async (files: FileList | null) => {
    const file = files?.[0];
    if (picker.current) picker.current.value = "";
    if (!file) return;
    const parsed = parseSkillFile(await file.text());
    if (!parsed.ok) return notify({ tone: "error", title: "Could not read the skill file", description: parsed.error });
    if (parsed.skills.length === 0) return notify({ tone: "error", title: "No skills to import", description: `${parsed.invalid} entr${parsed.invalid === 1 ? "y was" : "ies were"} not valid skills.` });
    setPending({ file: file.name, steps: planImport(parsed.skills, skills.data ?? []), invalid: parsed.invalid });
  };

  const runImport = useMutation({
    mutationFn: async (steps: ImportStep[]) => {
      let done = 0;
      for (const step of steps) {
        if (step.kind === "skip") continue;
        await createSkill(step.skill);
        done++;
      }
      return done;
    },
    onSuccess: (done) => {
      setPending(null);
      notify({ tone: "success", title: `Imported ${done} skill${done === 1 ? "" : "s"}` });
    },
    onError: (err) => notify({ tone: "error", title: "Import stopped", description: `${err.message} Skills imported before the error were kept.` }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: skillKeys.list }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteSkill(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: skillKeys.list });
      setConfirm(null);
      notify({ tone: "success", title: "Skill deleted" });
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete", description: err.message }),
  });

  return (
    <div className="hub skills">
      <header className="projects__head">
        <div>
          <p className="page__eyebrow">Extensions</p>
          <h1 className="hub__title">Skills</h1>
          <p className="hub__lede">
            Reusable prompts with fill-in fields. Write <code>{"{{name}}"}</code> anywhere in a template and PexVeth asks for it
            when you use the skill. Use skills here or from the <Sparkles size={13} aria-hidden /> button in Chat.
          </p>
        </div>
        <div className="button-row">
          <input ref={picker} type="file" accept=".json,application/json" hidden aria-hidden="true" tabIndex={-1} onChange={(e) => void choose(e.target.files)} />
          <Button icon={<Upload size={15} strokeWidth={1.75} />} disabled={!skills.isSuccess} onClick={() => picker.current?.click()}>
            Import
          </Button>
          {shown.length > 0 && (
            <Button icon={<Download size={15} strokeWidth={1.75} />} onClick={download}>
              {filter.trim() ? `Export ${shown.length}` : "Export"}
            </Button>
          )}
          {(skills.data?.length ?? 0) > 0 && (
            <Button icon={<Wand2 size={15} strokeWidth={1.75} />} disabled={addStarters.isPending} onClick={() => addStarters.mutate()}>
              Add starter skills
            </Button>
          )}
          <Button variant="primary" icon={<Plus size={15} strokeWidth={2} />} onClick={() => setEditing("new")}>
            New skill
          </Button>
        </div>
      </header>

      {skills.isPending ? (
        <Spinner label="Loading skills" />
      ) : skills.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load skills: {skills.error.message}
        </div>
      ) : skills.data.length === 0 ? (
        <EmptyState
          icon={<Wand2 size={28} strokeWidth={1.5} />}
          title="Your skill library is empty"
          actions={
            <div className="button-row">
              <Button variant="primary" icon={<Wand2 size={15} strokeWidth={1.75} />} disabled={addStarters.isPending} onClick={() => addStarters.mutate()}>
                {addStarters.isPending ? "Adding…" : "Add 5 starter skills"}
              </Button>
              <Button icon={<Plus size={15} strokeWidth={2} />} onClick={() => setEditing("new")}>
                Write your own
              </Button>
            </div>
          }
        >
          Start with code review, test writing, commit messages, explanations and product specs, then edit them to fit how you
          work.
        </EmptyState>
      ) : (
        <>
          <div className="skills__toolbar">
            <div className="convos__search skills__search" role="search">
              <Search size={15} strokeWidth={1.75} aria-hidden className="convos__search-icon" />
              <input className="input" type="search" placeholder="Filter skills" aria-label="Filter skills" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
            <span className="muted">
              {shown.length} of {skills.data.length}
            </span>
          </div>
          <ul className="project-grid" aria-label="Skills">
            {shown.map((s) => (
              <li key={s.id}>
                <article className="project-card skill-card">
                  <div className="skill-card__top">
                    <span className="project-card__icon" aria-hidden>
                      <Wand2 size={18} strokeWidth={1.6} />
                    </span>
                    <span className="skill-card__actions">
                      <IconButton label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                        <Pencil size={15} strokeWidth={1.6} />
                      </IconButton>
                      <IconButton label={`Delete ${s.name}`} onClick={() => setConfirm(s)}>
                        <Trash2 size={15} strokeWidth={1.6} />
                      </IconButton>
                    </span>
                  </div>
                  <h2 className="project-card__name">{s.name}</h2>
                  <p className="project-card__desc">{s.description || s.template}</p>
                  {s.variables.length > 0 && (
                    <ul className="chips" aria-label="Fields">
                      {s.variables.map((v) => (
                        <li key={v} className="chip">
                          {v}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="skill-card__foot">
                    <span className="muted">{s.useCount === 0 ? "Not used yet" : `Used ${s.useCount} time${s.useCount === 1 ? "" : "s"}`}</span>
                    <Button size="sm" variant="primary" icon={<Play size={13} strokeWidth={2} />} onClick={() => setRunning(s)}>
                      Use
                    </Button>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        </>
      )}

      <SkillEditor skill={editing} onClose={() => setEditing(null)} />
      <Dialog open={pending !== null} onClose={() => !runImport.isPending && setPending(null)} label="Import skills">
        {pending && <ImportPreview pending={pending} busy={runImport.isPending} onConfirm={() => runImport.mutate(pending.steps)} onCancel={() => setPending(null)} />}
      </Dialog>
      <SkillRunner skill={running} onClose={() => setRunning(null)} />
      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} label="Delete skill">
        {confirm && (
          <div className="auth">
            <h2 className="auth__title">Delete “{confirm.name}”?</h2>
            <p className="auth__subtitle">This removes the template from your library. Chats that used it are not affected.</p>
            <div className="button-row">
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(confirm.id)}>
                Delete skill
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

function ImportPreview({ pending, busy, onConfirm, onCancel }: { pending: PendingImport; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const adds = pending.steps.filter((s) => s.kind !== "skip").length;
  const label = { add: "New", rename: "Renamed", skip: "Already in library" } as const;
  return (
    <div className="auth skill-import">
      <h2 className="auth__title">Import skills</h2>
      <p className="auth__subtitle">
        From <code>{pending.file}</code>. Nothing in your library is overwritten: exact copies are skipped and different skills with a taken name get a new name.
      </p>
      <ul className="skill-import__list" aria-label="Skills in the file">
        {pending.steps.map((step, i) => (
          <li key={i} className="skill-import__row" data-kind={step.kind}>
            <span className="skill-import__name">{step.skill.name}</span>
            <span className="skill-import__kind">{step.kind === "rename" ? `${label.rename} from “${step.from}”` : label[step.kind]}</span>
          </li>
        ))}
      </ul>
      {pending.invalid > 0 && (
        <p className="field__hint field__hint--warn">
          {pending.invalid} entr{pending.invalid === 1 ? "y isn't a valid skill" : "ies aren't valid skills"} and will be left out.
        </p>
      )}
      <div className="button-row">
        <Button variant="primary" disabled={busy || adds === 0} onClick={onConfirm}>
          {busy ? "Importing…" : adds === 0 ? "Nothing new to import" : `Import ${adds} skill${adds === 1 ? "" : "s"}`}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function SkillEditor({ skill, onClose }: { skill: Skill | "new" | null; onClose: () => void }) {
  const open = skill !== null;
  const existing = skill && skill !== "new" ? skill : null;
  return (
    <Dialog open={open} onClose={onClose} label={existing ? "Edit skill" : "New skill"}>
      {open && <SkillForm key={existing?.id ?? "new"} existing={existing} onClose={onClose} />}
    </Dialog>
  );
}

function SkillForm({ existing, onClose }: { existing: Skill | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(existing?.name ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [template, setTemplate] = useState(existing?.template ?? "");
  const variables = skillVariables(template);

  const save = useMutation({
    mutationFn: () => (existing ? updateSkill(existing.id, { name, description, template }) : createSkill({ name, description, template })),
    onSuccess: async (s) => {
      await queryClient.invalidateQueries({ queryKey: skillKeys.list });
      notify({ tone: "success", title: existing ? "Skill saved" : `Created “${s.name}”` });
      onClose();
    },
    onError: (err) => notify({ tone: "error", title: "Could not save the skill", description: err.message }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && template.trim()) save.mutate();
  };

  return (
    <form className="auth skill-form" onSubmit={submit}>
      <h2 className="auth__title">{existing ? "Edit skill" : "New skill"}</h2>
      <p className="auth__subtitle">
        Put <code>{"{{field}}"}</code> where you want to fill something in each time, for example <code>{"{{code}}"}</code>.
      </p>
      <div className="field">
        <label className="field__label" htmlFor="skill-name">
          Name
        </label>
        <input id="skill-name" className="input" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="skill-desc">
          Description <span className="field__optional">optional</span>
        </label>
        <input id="skill-desc" className="input" maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="skill-template">
          Template
        </label>
        <textarea
          id="skill-template"
          className="input input--area input--code"
          rows={10}
          maxLength={SKILL_TEMPLATE_MAX}
          placeholder={"Review this {{language}} code for bugs:\n\n{{code}}"}
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
        />
        <p className="field__hint">
          {variables.length === 0 ? "No fields yet." : `Fields: ${variables.join(", ")}`} · {template.length.toLocaleString()} /{" "}
          {SKILL_TEMPLATE_MAX.toLocaleString()}
        </p>
      </div>
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={!name.trim() || !template.trim() || save.isPending}>
          {save.isPending ? "Saving…" : existing ? "Save changes" : "Create skill"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
