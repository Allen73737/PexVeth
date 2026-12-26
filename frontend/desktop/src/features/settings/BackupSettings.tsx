import { useState, type FormEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseBackup, FolderOpen, History } from "lucide-react";
import {
  API_PATHS,
  BACKUP_PASSPHRASE_MIN,
  BackupContentsSchema,
  BackupFilesResponseSchema,
  BackupRunResponseSchema,
  BackupStateSchema,
  RestoreResponseSchema,
  type BackupContents,
  type BackupFile,
  type BackupState,
} from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { formatBytes } from "./StorageSettings";

const KEY = ["backup"];
const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const date = (iso: string) => when.format(new Date(iso));
/** A large history takes a while to encrypt, or to put back. */
const TIMEOUT_MS = 10 * 60_000;
const post = (path: string, body?: unknown) => sessionActions.request(path, { method: "POST", timeoutMs: TIMEOUT_MS, ...(body ? { body } : {}) });

/** Encrypted backups to a folder, daily or by hand, and restoring them (D-037). */
export function BackupSettings() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: async () => BackupStateSchema.parse(await sessionActions.request(API_PATHS.backup)) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const [editing, setEditing] = useState(false);
  const run = useMutation({
    mutationFn: async () => BackupRunResponseSchema.parse(await post(API_PATHS.backupRun)).file,
    onSuccess: (f) => {
      notify({ tone: "success", title: "Backed up", description: `${f.name} (${formatBytes(f.bytes)}), read back and checked.` });
      return refresh();
    },
    onError: (err) => {
      notify({ tone: "error", title: "Backup failed", description: err.message });
      void refresh();
    },
  });
  const stop = useMutation({ mutationFn: () => sessionActions.request<void>(API_PATHS.backup, { method: "DELETE" }), onSuccess: refresh });

  if (state.isPending) return <Section><Spinner label="Reading backup settings" /></Section>;
  if (state.isError) return <Section><p className="callout callout--error">{state.error.message}</p></Section>;
  if (!state.data.available) return <Section><p className="muted">Backups work in the PexVeth desktop app.</p></Section>;
  const s = state.data.settings;
  return (
    <Section>
      <p className="settings__lede">
        A backup holds your chats, projects, agents, skills, memories, workflows and model aliases, encrypted with your passphrase. Provider keys, API keys, sign-ins and email accounts are never in
        it.
      </p>
      {s && !editing ? (
        <div className="hub__panel">
          <p>
            {s.auto ? "Backing up daily" : "Backing up when you ask"} to <code className="pv-selectable">{s.folder}</code>, keeping the newest {s.keep}.
          </p>
          <p className={s.lastError ? "auth__error" : "muted"} role="status">
            {s.lastError ?? (s.lastRunAt ? `Last backup ${date(s.lastRunAt)}.` : "No backup yet.")}
          </p>
          <div className="button-row">
            <Button variant="primary" icon={<DatabaseBackup size={14} />} disabled={run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? "Backing up…" : "Back up now"}
            </Button>
            <Button onClick={() => setEditing(true)}>Change</Button>
            <Button variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate()}>
              Turn off
            </Button>
          </div>
        </div>
      ) : (
        <SetUp
          current={s}
          onCancel={s ? () => setEditing(false) : null}
          onSaved={() => {
            setEditing(false);
            // The first backup starts at once, so the user sees that it works.
            run.mutate();
          }}
        />
      )}
      <Restore folder={s?.folder ?? ""} files={state.data.files} />
    </Section>
  );
}

function SetUp({ current, onCancel, onSaved }: { current: BackupState["settings"]; onCancel: (() => void) | null; onSaved: () => void }) {
  const [folder, setFolder] = useState(current?.folder ?? "");
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [auto, setAuto] = useState(current?.auto ?? true);
  const [keep, setKeep] = useState(current?.keep ?? 14);
  const save = useMutation({
    mutationFn: () => sessionActions.request(API_PATHS.backup, { method: "PUT", body: { folder: folder.trim(), auto, keep, ...(passphrase ? { passphrase } : {}) } }),
    onSuccess: onSaved,
  });
  const unchanged = !!current && !passphrase && !again;
  const problem = unchanged ? null : passphrase.length < BACKUP_PASSPHRASE_MIN ? `Use at least ${BACKUP_PASSPHRASE_MIN} characters.` : passphrase !== again ? "The two passphrases are different." : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (folder.trim() && !problem) save.mutate();
  };
  return (
    <form className="hub__panel auth" onSubmit={submit} aria-label="Set up backups">
      <FolderField id="backup-folder" value={folder} onChange={setFolder} hint="Best on another drive, or a folder your cloud drive copies." />
      <div className="field">
        <label className="field__label" htmlFor="backup-pass">
          Passphrase
        </label>
        <input id="backup-pass" className="input" type="password" autoComplete="new-password" placeholder={current ? "Leave empty to keep the current one" : ""} value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="backup-again">
          Passphrase again
        </label>
        <input id="backup-again" className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        <small className="field__hint">Write it down. Without it nobody can open the backups, not even you.</small>
      </div>
      <label className="check">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Back up every day while PexVeth is open
      </label>
      <div className="field">
        <label className="field__label" htmlFor="backup-keep">
          Backups to keep
        </label>
        <input id="backup-keep" className="input" type="number" min={1} max={60} value={keep} onChange={(e) => setKeep(Math.min(60, Math.max(1, Number(e.target.value) || 1)))} />
      </div>
      {(passphrase || again) && problem && <p className="auth__error">{problem}</p>}
      {save.isError && (
        <p className="auth__error" role="alert">
          {save.error.message}
        </p>
      )}
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={!folder.trim() || !!problem || save.isPending}>
          {save.isPending ? "Saving…" : current ? "Save and back up" : "Turn on backups"}
        </Button>
        {onCancel && (
          <Button variant="ghost" type="button" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function Restore({ folder: configured, files: known }: { folder: string; files: BackupFile[] }) {
  const queryClient = useQueryClient();
  const [other, setOther] = useState("");
  const [name, setName] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const found = useMutation({ mutationFn: async (folder: string) => ({ folder, files: BackupFilesResponseSchema.parse(await post(API_PATHS.backupFiles, { folder })).files }) });
  const folder = found.data?.folder ?? configured;
  const files = found.data?.files ?? known;
  const input = { folder, name, passphrase };
  const preview = useMutation({ mutationFn: async () => BackupContentsSchema.parse(await post(API_PATHS.backupPreview, input)) });
  const restore = useMutation({
    mutationFn: async () => RestoreResponseSchema.parse(await post(API_PATHS.backupRestore, input)),
    onSuccess: (r) => {
      notify({ tone: "success", title: "Backup restored", description: r.added + r.updated ? `${r.added} added, ${r.updated} updated.` : "You already had everything in it." });
      setPassphrase("");
      preview.reset();
      // Every list may have changed.
      void queryClient.invalidateQueries();
    },
  });
  const choose = (n: string) => {
    setName(n);
    preview.reset();
    restore.reset();
  };
  return (
    <div className="hub__panel" role="group" aria-label="Restore a backup">
      <h3 className="panel__title">Restore a backup</h3>
      <p className="muted">Restoring adds what is missing and updates older items. Nothing made since the backup is removed or overwritten.</p>
      <FolderField id="restore-folder" label="Look in another folder" value={other} onChange={setOther} />
      <Button size="sm" disabled={!other.trim() || found.isPending} onClick={() => found.mutate(other.trim(), { onSuccess: () => choose("") })}>
        {found.isPending ? "Looking…" : "Find backups"}
      </Button>
      {found.isError && <p className="auth__error">{found.error.message}</p>}
      {files.length === 0 ? (
        <p className="muted">{folder ? `No backups in ${folder}.` : "Choose the folder your backups are in."}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            preview.mutate();
          }}
        >
          <div className="field">
            <label className="field__label" htmlFor="restore-file">
              Backup
            </label>
            <select id="restore-file" className="input" value={name} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose one</option>
              {files.map((f) => (
                <option key={f.name} value={f.name}>
                  {date(f.at)} · {formatBytes(f.bytes)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="restore-pass">
              Its passphrase
            </label>
            <input
              id="restore-pass"
              className="input"
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(e) => {
                setPassphrase(e.target.value);
                preview.reset();
              }}
            />
          </div>
          {(preview.error ?? restore.error) && (
            <p className="auth__error" role="alert">
              {(preview.error ?? restore.error)!.message}
            </p>
          )}
          {preview.data && <p role="status">{contents(preview.data)}</p>}
          <div className="button-row">
            <Button type="submit" disabled={!name || !passphrase || preview.isPending}>
              {preview.isPending ? "Opening…" : "See what's in it"}
            </Button>
            {preview.data && (
              <Button variant="primary" icon={<History size={14} />} disabled={restore.isPending} onClick={() => restore.mutate()}>
                {restore.isPending ? "Restoring…" : "Restore"}
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

function contents(c: BackupContents): string {
  const parts: [number, string, string][] = [
    [c.chats, "chat", "chats"],
    [c.projects, "project", "projects"],
    [c.agents, "agent", "agents"],
    [c.skills, "skill", "skills"],
    [c.memories, "memory", "memories"],
    [c.workflows, "workflow (restored switched off)", "workflows (restored switched off)"],
    [c.aliases, "model alias", "model aliases"],
  ];
  const some = parts.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  return `From ${date(c.at)}: ${some.length ? some.join(", ") : "nothing"}.`;
}

function FolderField({ id, label = "Backup folder", value, onChange, hint }: { id: string; label?: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const pick = async () => {
    const chosen = await invoke<string | null>("folder_pick");
    if (chosen) onChange(chosen);
  };
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <div className="agent-change__row">
        <input id={id} className="input" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} placeholder="D:\Backups" />
        {isNative() && (
          <Button type="button" icon={<FolderOpen size={14} />} onClick={() => void pick()}>
            Choose
          </Button>
        )}
      </div>
      {hint && <small className="field__hint">{hint}</small>}
    </div>
  );
}

function Section({ children }: { children: ReactNode }) {
  return (
    <section>
      <h2 className="settings__title">Backup</h2>
      {children}
    </section>
  );
}
