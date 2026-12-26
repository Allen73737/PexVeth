import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { ClipboardCopy, FolderOpen, RefreshCw } from "lucide-react";
import { Button, Spinner, StatusDot } from "@pexveth/shared-ui";
import { BACKEND_URL } from "../../services/backend";
import { isNative } from "../../services/native";
import { openReleasePage } from "../../services/updates";
import { useAppInfo, useBackendHealth } from "../../hooks/useStatus";
import { notify } from "../../stores/notifications";

/** What PexVeth is running on, its logs, and a report to copy (D-042). */
export function DiagnosticsSettings() {
  const health = useBackendHealth();
  const appInfo = useAppInfo();
  const about = [
    `PexVeth ${appInfo.data?.version ?? __APP_VERSION__} on ${appInfo.data?.os ?? "?"}/${appInfo.data?.arch ?? "?"}, Tauri ${appInfo.data?.tauriVersion ?? "?"}`,
    `Engine: ${health.data ? `${health.data.status}, version ${health.data.version}, database ${health.data.database.status}` : `not answering${health.error ? ` (${health.error.message})` : ""}`}`,
  ].join("\n");
  return (
    <section>
      <h2 className="settings__title">Diagnostics</h2>
      <dl className="kv pv-selectable">
        <dt>Backend URL</dt>
        <dd>
          <code>{BACKEND_URL}</code>
        </dd>
        <dt>Backend</dt>
        <dd>
          {health.isPending ? (
            <Spinner label="Checking backend" />
          ) : health.isError ? (
            <span className="kv__inline">
              <StatusDot tone="error" label="offline" /> Unreachable: {health.error.message}. Start it with <code>pnpm dev:backend</code>.
            </span>
          ) : (
            <span className="kv__inline">
              <StatusDot tone={health.data.status === "ok" ? "ok" : "warning"} label={health.data.status} />
              {health.data.status} · v{health.data.version} · up {health.data.uptimeSeconds}s
            </span>
          )}
        </dd>
        <dt>Database</dt>
        <dd>
          {health.data
            ? `${health.data.database.driver}: ${health.data.database.status}${health.data.database.latencyMs != null ? ` (${health.data.database.latencyMs} ms)` : ""}`
            : "n/a"}
        </dd>
        <dt>Native runtime</dt>
        <dd>
          {!isNative()
            ? "Not running inside the desktop shell (browser preview)"
            : appInfo.data
              ? `PexVeth ${appInfo.data.version} · Tauri ${appInfo.data.tauriVersion} · ${appInfo.data.os}/${appInfo.data.arch}`
              : appInfo.isError
                ? `Error: ${String((appInfo.error as { message?: string }).message ?? appInfo.error)}`
                : "Loading…"}
        </dd>
        <dt>Local database</dt>
        <dd>{appInfo.data ? `SQLite schema v${appInfo.data.localDbSchemaVersion}` : "n/a"}</dd>
      </dl>
      {isNative() && <LogsPanel about={about} />}
    </section>
  );
}

interface LogView {
  app: string;
  engine: string;
  crashed: boolean;
}

const REPORT_LINES = 60;
const ISSUES = "https://github.com/Allen73737/PexVeth/issues/new";
const failed = (title: string) => (err: unknown) => notify({ tone: "error", title, description: err && typeof err === "object" && "message" in err ? String(err.message) : String(err) });

/** Lines worth reading first: warnings and errors, from either log's format. */
export const isTrouble = (line: string) => /"level":(?:[4-6]0)|^\S+Z (?:error|warn|crash) /.test(line);

/** The text of a report: what is running, then the end of each log. */
export function reportOf(about: string, logs: LogView, note: string): string {
  const end = (text: string) => text.trimEnd().split("\n").slice(-REPORT_LINES).join("\n") || "(empty)";
  return [note.trim() && `What happened:\n${note.trim()}\n`, about, logs.crashed ? "The last run ended without closing properly." : "", `\napp.log\n${end(logs.app)}`, `\nengine.log\n${end(logs.engine)}`].filter(Boolean).join("\n");
}

function LogsPanel({ about }: { about: string }) {
  const logs = useQuery({ queryKey: ["logs"], queryFn: () => invoke<LogView>("logs_read"), staleTime: 0 });
  const [which, setWhich] = useState<"app" | "engine">("app");
  const [trouble, setTrouble] = useState(false);
  const [report, setReport] = useState(false);
  const [note, setNote] = useState("");
  const text = logs.data?.[which] ?? "";
  const shown = useMemo(() => (trouble ? text.split("\n").filter(isTrouble).join("\n") : text), [text, trouble]);
  const body = logs.data ? reportOf(about, logs.data, note) : "";
  return (
    <>
      <h3 className="settings__subtitle">Logs</h3>
      <p className="muted">Kept on this PC and never sent. Email addresses, keys and your user name are removed before you see them here.</p>
      {logs.data?.crashed && (
        <p className="callout" role="status">
          PexVeth didn't close properly last time. If it crashed, app.log says where.
        </p>
      )}
      <div className="button-row">
        <select className="input input--sm" aria-label="Log" value={which} onChange={(e) => setWhich(e.target.value as "app" | "engine")}>
          <option value="app">App</option>
          <option value="engine">Engine</option>
        </select>
        <label className="check">
          <input type="checkbox" checked={trouble} onChange={(e) => setTrouble(e.target.checked)} /> Only problems
        </label>
        <Button size="sm" icon={<RefreshCw size={13} />} disabled={logs.isFetching} onClick={() => void logs.refetch()}>
          Refresh
        </Button>
        <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void invoke("logs_open_folder").catch(failed("Couldn't open the folder"))}>
          Open folder
        </Button>
      </div>
      {logs.isPending ? (
        <Spinner label="Reading logs" />
      ) : logs.isError ? (
        <p className="callout callout--error">Couldn't read the logs.</p>
      ) : (
        // Focusable, so it can be scrolled with the keyboard.
        <pre className="logs pv-selectable" tabIndex={0} aria-label={`${which} log`}>
          {shown.trimEnd() || (trouble ? "No problems logged." : "Nothing logged yet.")}
        </pre>
      )}
      <h3 className="settings__subtitle">Report a problem</h3>
      {!report ? (
        <Button size="sm" disabled={!logs.data} onClick={() => setReport(true)}>
          Write a report
        </Button>
      ) : (
        <div className="hub__panel">
          <label className="field">
            <span className="field__label">What happened?</span>
            <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <p className="muted">This is the whole report. Read it first: GitHub issues are public. Copy it, then paste it into a new issue.</p>
          <pre className="logs pv-selectable" tabIndex={0} aria-label="Report">
            {body}
          </pre>
          <div className="button-row">
            <Button size="sm" variant="primary" icon={<ClipboardCopy size={13} />} onClick={() => void navigator.clipboard.writeText(body).then(() => notify({ tone: "success", title: "Report copied" }), failed("Couldn't copy"))}>
              Copy report
            </Button>
            <Button size="sm" onClick={() => void openReleasePage(ISSUES).catch(failed("Couldn't open GitHub"))}>
              Open a GitHub issue
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
