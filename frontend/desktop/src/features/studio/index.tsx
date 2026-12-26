import { lazy, Suspense, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Code2, Files, FlaskConical, FolderOpen, GitBranch, PanelRight, Search, TerminalSquare, Users, X } from "lucide-react";
import { Button, IconButton, Kbd, SplitPane, Spinner } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { notify } from "../../stores/notifications";
import { Assistant } from "./Assistant";
import { CodeMenu, FixesDialog, RenameDialog, UsesPanel } from "./CodeMenu";
import { CompletionMenu } from "./CompletionMenu";
import { FileTree } from "./FileTree";
import { GitPanel } from "./GitPanel";
import { basename, errorMessage, forgetWorkspace, pickWorkspace, recentWorkspaces, type WorkspaceRoot } from "./native";
import { RacePanel } from "./RacePanel";
import { QuickOpen } from "./QuickOpen";
import { SearchPanel } from "./SearchPanel";
import { isDirty, useStudio, type SidebarView } from "./store";
import { TestsPanel } from "./TestsPanel";
import { TerminalPanel } from "./TerminalPanel";

// CodeMirror is the largest part of Studio; load it only when a file is opened.
const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));

export default function StudioWorkspace() {
  const root = useStudio((s) => s.root);
  if (!isNative()) {
    return (
      <div className="studio-welcome">
        <Code2 size={28} strokeWidth={1.25} aria-hidden className="studio-welcome__icon" />
        <h1 className="studio-welcome__title">Studio runs in the desktop app</h1>
        <p className="studio-welcome__lede">
          Studio edits files and runs commands on this PC, which a browser tab is not allowed to do. Start it with{" "}
          <code>pnpm dev:desktop</code> or install PexVeth for Windows.
        </p>
      </div>
    );
  }
  return root ? <StudioShell root={root} /> : <Welcome />;
}

function Welcome() {
  const queryClient = useQueryClient();
  const recent = useQuery({ queryKey: ["studio", "recent"], queryFn: recentWorkspaces });
  const [opening, setOpening] = useState(false);

  const open = async () => {
    setOpening(true);
    try {
      const root = await pickWorkspace();
      if (root) useStudio.getState().openRoot(root);
    } catch (err) {
      notify({ tone: "error", title: "Could not open that folder", description: errorMessage(err) });
    } finally {
      setOpening(false);
    }
  };

  const forget = async (r: WorkspaceRoot) => {
    await forgetWorkspace(r.path);
    await queryClient.invalidateQueries({ queryKey: ["studio", "recent"] });
  };

  return (
    <div className="studio-welcome">
      <Code2 size={28} strokeWidth={1.25} aria-hidden className="studio-welcome__icon" />
      <h1 className="studio-welcome__title">Studio</h1>
      <p className="studio-welcome__lede">
        Open a project folder to browse and edit files, search, use Git, run commands and work with the assistant. PexVeth
        only touches folders you open here, and nothing is uploaded except what you send to the assistant.
      </p>
      <Button variant="primary" icon={<FolderOpen size={15} strokeWidth={1.75} />} disabled={opening} onClick={() => void open()}>
        {opening ? "Choose a folder…" : "Open folder"}
      </Button>
      {recent.isPending ? (
        <Spinner label="Loading recent folders" />
      ) : recent.data && recent.data.length > 0 ? (
        <section className="studio-recent" aria-labelledby="studio-recent-title">
          <h2 id="studio-recent-title" className="studio-recent__title">
            Recent
          </h2>
          <ul>
            {recent.data.map((r) => (
              <li key={r.path} className="studio-recent__item">
                <button type="button" className="studio-recent__open" onClick={() => useStudio.getState().openRoot(r)}>
                  <span className="studio-recent__name">{r.name}</span>
                  <span className="studio-recent__path">{r.path}</span>
                </button>
                <IconButton label={`Remove ${r.name} from recent`} onClick={() => void forget(r)}>
                  <X size={14} strokeWidth={1.6} />
                </IconButton>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

const VIEWS: { id: SidebarView; label: string; icon: typeof Files }[] = [
  { id: "files", label: "Explorer", icon: Files },
  { id: "search", label: "Search", icon: Search },
  { id: "git", label: "Source control", icon: GitBranch },
  { id: "tests", label: "Tests", icon: FlaskConical },
  { id: "race", label: "Agents side by side", icon: Users },
];

function StudioShell({ root }: { root: WorkspaceRoot }) {
  const sidebar = useStudio((s) => s.sidebar);
  const sidebarSize = useStudio((s) => s.sidebarSize);
  const assistantOpen = useStudio((s) => s.assistantOpen);
  const assistantSize = useStudio((s) => s.assistantSize);
  const terminalOpen = useStudio((s) => s.terminalOpen);
  const tabs = useStudio((s) => s.tabs);
  const [quickOpen, setQuickOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const [closing, setClosing] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "p" && !e.shiftKey) {
        e.preventDefault();
        setQuickOpen(true);
      } else if (mod && e.key === "`") {
        e.preventDefault();
        useStudio.getState().setTerminalOpen(!useStudio.getState().terminalOpen);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        useStudio.getState().setSidebar("search");
      } else if (mod && e.key.toLowerCase() === "w") {
        const active = useStudio.getState().activePath;
        if (active) {
          e.preventDefault();
          requestClose(active);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Warn before the window closes with unsaved files.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useStudio.getState().tabs.some(isDirty)) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const requestClose = (path: string) => {
    const tab = useStudio.getState().tabs.find((t) => t.path === path);
    if (tab && isDirty(tab)) setClosing(path);
    else useStudio.getState().closeTab(path);
  };

  const closeFolder = () => {
    if (useStudio.getState().tabs.some(isDirty)) {
      notify({ tone: "warning", title: "Save or close files with unsaved changes first" });
      return;
    }
    useStudio.getState().closeRoot();
  };

  const side = (
    <div className="studio-side">
      <div className="studio-side__tabs" role="tablist" aria-label="Studio panels">
        {VIEWS.map((v) => (
          <IconButton key={v.id} label={v.label} role="tab" aria-selected={sidebar === v.id} data-active={sidebar === v.id || undefined} onClick={() => useStudio.getState().setSidebar(v.id)}>
            <v.icon size={16} strokeWidth={1.6} />
          </IconButton>
        ))}
        <span className="studio-side__spacer" />
        <IconButton label="Close folder" onClick={closeFolder}>
          <X size={15} strokeWidth={1.6} />
        </IconButton>
      </div>
      {sidebar === "files" ? <FileTree key={root.path} /> : sidebar === "search" ? <SearchPanel /> : sidebar === "race" ? <RacePanel /> : sidebar === "tests" ? <TestsPanel key={root.path} /> : <GitPanel />}
    </div>
  );

  const center = (
    <div className="studio-center">
      <EditorArea onSelection={setSelection} requestClose={requestClose} />
      <UsesPanel />
      {terminalOpen && <TerminalPanel />}
      <div className="studio-bar">
        <button type="button" className="studio-bar__item" onClick={() => setQuickOpen(true)}>
          Go to file <Kbd keys="Ctrl+P" />
        </button>
        <button type="button" className="studio-bar__item" aria-pressed={terminalOpen} onClick={() => useStudio.getState().setTerminalOpen(!terminalOpen)}>
          <TerminalSquare size={13} strokeWidth={1.6} aria-hidden /> Terminal <Kbd keys="Ctrl+`" />
        </button>
        <CodeMenu />
        <CompletionMenu />
        <span className="studio-bar__spacer" />
        {tabs.some(isDirty) && <span className="studio-bar__item studio-bar__item--warn">{tabs.filter(isDirty).length} unsaved</span>}
        {!assistantOpen && (
          <button type="button" className="studio-bar__item" onClick={() => useStudio.getState().setAssistantOpen(true)}>
            <PanelRight size={13} strokeWidth={1.6} aria-hidden /> Assistant
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="studio">
      <SplitPane side={side} size={sidebarSize} onSizeChange={(n) => useStudio.getState().setSidebarSize(n)} min={200} max={480} label="Resize Studio sidebar">
        <SplitPane
          side={<Assistant selection={selection} />}
          placement="end"
          size={assistantSize}
          onSizeChange={(n) => useStudio.getState().setAssistantSize(n)}
          min={300}
          max={640}
          label="Resize assistant"
          collapsed={!assistantOpen}
        >
          {center}
        </SplitPane>
      </SplitPane>
      <QuickOpen open={quickOpen} onClose={() => setQuickOpen(false)} />
      <RenameDialog />
      <FixesDialog />
      <UnsavedDialog path={closing} onDone={() => setClosing(null)} />
    </div>
  );
}

function EditorArea({ onSelection, requestClose }: { onSelection: (text: string) => void; requestClose: (path: string) => void }) {
  const tabs = useStudio((s) => s.tabs);
  const activePath = useStudio((s) => s.activePath);
  const reveal = useStudio((s) => s.reveal);
  const active = tabs.find((t) => t.path === activePath);

  if (tabs.length === 0) {
    return (
      <div className="studio-editor studio-editor--empty">
        <p>Open a file from the explorer, or press <Kbd keys="Ctrl+P" /> to find one.</p>
      </div>
    );
  }

  return (
    <div className="studio-editor">
      <div className="studio-tabs" role="tablist" aria-label="Open files">
        {tabs.map((t) => (
          <div key={t.path} className="studio-tab" data-active={t.path === activePath || undefined} title={t.path}>
            <button type="button" role="tab" aria-selected={t.path === activePath} className="studio-tab__label" onClick={() => useStudio.getState().setActive(t.path)} onAuxClick={(e) => e.button === 1 && requestClose(t.path)}>
              {basename(t.path)}
              {isDirty(t) && <span className="studio-tab__dirty" aria-label="unsaved" />}
            </button>
            <IconButton label={`Close ${basename(t.path)}`} onClick={() => requestClose(t.path)}>
              <X size={12} strokeWidth={1.75} />
            </IconButton>
          </div>
        ))}
      </div>
      {active && (
        <div className="studio-editor__body">
          {active.conflict && (
            <div className="studio-conflict" role="alert">
              <span>{active.path} changed on disk after you opened it.</span>
              <Button size="sm" onClick={() => void useStudio.getState().reload(active.path)}>
                Load disk version
              </Button>
              <Button size="sm" variant="danger" onClick={() => void useStudio.getState().save(active.path, { overwrite: true })}>
                Overwrite with mine
              </Button>
            </div>
          )}
          {active.status === "loading" ? (
            <Spinner label={`Opening ${active.path}`} />
          ) : active.status === "error" ? (
            <p className="callout callout--error studio-editor__msg">{active.error}</p>
          ) : active.binary ? (
            <p className="studio-editor__msg muted">This is a binary file. Studio opens text files only.</p>
          ) : (
            <Suspense fallback={<Spinner label="Loading editor" />}>
              <Editor
              key={active.path}
              path={active.path}
              value={active.content}
              onChange={(v) => useStudio.getState().setContent(active.path, v)}
              onSave={() => void useStudio.getState().save(active.path)}
              onSelectionChange={onSelection}
              revealLine={reveal?.path === active.path ? reveal.line : null}
              />
            </Suspense>
          )}
        </div>
      )}
    </div>
  );
}

function UnsavedDialog({ path, onDone }: { path: string | null; onDone: () => void }) {
  if (!path) return null;
  const name = basename(path);
  return (
    <div className="pv-dialog-scrim" onMouseDown={(e) => e.target === e.currentTarget && onDone()}>
      <div className="pv-dialog" role="dialog" aria-modal="true" aria-label="Unsaved changes">
        <div className="auth">
          <h2 className="auth__title">Save changes to {name}?</h2>
          <p className="auth__subtitle">Your changes will be lost if you don't save them.</p>
          <div className="button-row">
            <Button
              variant="primary"
              autoFocus
              onClick={async () => {
                if (await useStudio.getState().save(path)) useStudio.getState().closeTab(path);
                onDone();
              }}
            >
              Save
            </Button>
            <Button
              onClick={() => {
                useStudio.getState().closeTab(path);
                onDone();
              }}
            >
              Don't save
            </Button>
            <Button variant="ghost" onClick={onDone}>
              Cancel
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
