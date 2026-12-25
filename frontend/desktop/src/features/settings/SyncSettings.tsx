import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, RefreshCcw } from "lucide-react";
import { API_PATHS, SyncRunResponseSchema as Report, SyncStateSchema, type SyncReport as Summary } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { DeviceSyncPanel } from "./DeviceSyncPanel";
import { TunnelPanel } from "./TunnelPanel";

const KEY = ["sync"];
const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const say = (r: Summary) =>
  r.devices === 0
    ? "No other PC has synced yet."
    : `${r.devices} other PC${r.devices === 1 ? "" : "s"}: ${r.added} added, ${r.updated} updated, ${r.deleted} deleted.`;

/** Sync through a folder the user's PCs already share (D-029). */
export function SyncSettings() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: async () => SyncStateSchema.parse(await sessionActions.request(API_PATHS.sync)) });
  const [folder, setFolder] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const done = (title: string) => (r: { report: Summary }) => {
    notify({ tone: r.report.unreadable.length ? "warning" : "success", title, description: `${say(r.report)}${r.report.unreadable.length ? " Some files use a different passphrase." : ""}` });
    setPassphrase("");
    setAgain("");
    return queryClient.invalidateQueries({ queryKey: KEY });
  };
  const fail = (err: Error) => {
    notify({ tone: "error", title: "Sync failed", description: err.message });
    void queryClient.invalidateQueries({ queryKey: KEY });
  };
  const setUp = useMutation({
    mutationFn: async () => Report.parse(await sessionActions.request(API_PATHS.sync, { method: "PUT", body: { folder: folder.trim(), passphrase } })),
    onSuccess: done("Sync is on"),
    onError: fail,
  });
  const run = useMutation({ mutationFn: async () => Report.parse(await sessionActions.request(API_PATHS.syncRun, { method: "POST" })), onSuccess: done("Synced"), onError: fail });
  const stop = useMutation({
    mutationFn: () => sessionActions.request<void>(API_PATHS.sync, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
  const pick = async () => {
    const chosen = await invoke<string | null>("folder_pick");
    if (chosen) setFolder(chosen);
  };
  const problem = passphrase.length < 10 ? "Use at least 10 characters." : passphrase !== again ? "The two passphrases are different." : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (folder.trim() && !problem) setUp.mutate();
  };

  const s = state.data?.settings;
  return (
    <section>
      <h2 className="settings__title">Sync</h2>
      <DeviceSyncPanel />
      <TunnelPanel />
      <h3 className="panel__title" style={{ marginBottom: 8 }}>Encrypted PC-to-PC folder sync</h3>
      {state.isPending ? (
        <Spinner label="Reading sync settings" />
      ) : state.isError ? (
        <p className="callout callout--error">{state.error.message}</p>
      ) : !state.data.available ? (
        <p className="muted">Sync works in the PexVeth desktop app.</p>
      ) : s ? (
        <div className="hub__panel">
          <p>
            Syncing through <code className="pv-selectable">{s.folder}</code> every 5 minutes while PexVeth is open.
          </p>
          <p className={s.lastError ? "auth__error" : "muted"} role="status">
            {s.lastError ?? (s.lastRunAt ? `Last synced ${when.format(new Date(s.lastRunAt))}. ${s.lastReport ? say(s.lastReport) : ""}` : "Not synced yet.")}
            {!!s.lastReport?.unreadable.length && " Some PCs use a different passphrase, so their files can't be read."}
          </p>
          <div className="button-row">
            <Button variant="primary" icon={<RefreshCcw size={14} />} disabled={run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? "Syncing…" : "Sync now"}
            </Button>
            <Button variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate()}>
              Stop syncing
            </Button>
          </div>
        </div>
      ) : (
        <form className="hub__panel auth" onSubmit={submit}>
          <p className="muted">
            Keep chats, projects, agents and skills the same on all your PCs. Choose a folder that OneDrive, Dropbox or Google Drive already copies between them, and use the same passphrase on each
            PC. Everything is encrypted with it before it is written, so the folder's owner can't read it. Keys, sign-ins, MCP servers and email accounts stay on each PC.
          </p>
          <div className="field">
            <label className="field__label" htmlFor="sync-folder">
              Shared folder
            </label>
            <div className="agent-change__row">
              <input id="sync-folder" className="input" spellCheck={false} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="C:\Users\you\OneDrive" />
              {isNative() && (
                <Button type="button" icon={<FolderOpen size={14} />} onClick={() => void pick()}>
                  Choose
                </Button>
              )}
            </div>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="sync-pass">
              Passphrase
            </label>
            <input id="sync-pass" className="input" type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="sync-again">
              Passphrase again
            </label>
            <input id="sync-again" className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            <small className="field__hint">Write it down. It can't be recovered, and without it the other PCs can't read what this one writes.</small>
          </div>
          {passphrase && problem && <p className="auth__error">{problem}</p>}
          <Button type="submit" variant="primary" disabled={!folder.trim() || !!problem || setUp.isPending}>
            {setUp.isPending ? "Syncing…" : "Turn on sync"}
          </Button>
        </form>
      )}
    </section>
  );
}
