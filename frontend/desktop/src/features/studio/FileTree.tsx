import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { ChevronRight, File, FilePlus, Folder, FolderOpen, FolderPlus, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Button, Dialog, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { basename, createEntry, dirname, errorMessage, listDir, renameEntry, trashEntry, type DirEntry } from "./native";
import { isDirty, useStudio } from "./store";

type Draft = { kind: "file" | "dir"; parent: string } | { kind: "rename"; path: string };

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

function validName(name: string): string | null {
  const n = name.trim();
  if (!n) return "Enter a name.";
  if (/[<>:"|?*\\]/.test(n) || n.split("/").some((p) => p === ".." || p === ".")) return "That name is not allowed on Windows.";
  return null;
}

export function FileTree() {
  const root = useStudio((s) => s.root)!;
  const revision = useStudio((s) => s.revision);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([""]));
  const [children, setChildren] = useState<Record<string, DirEntry[] | "loading" | { error: string }>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmTrash, setConfirmTrash] = useState<DirEntry | null>(null);

  const load = useCallback(
    async (dir: string) => {
      setChildren((c) => ({ ...c, [dir]: c[dir] && c[dir] !== "loading" ? c[dir] : "loading" }));
      try {
        const entries = await listDir(root.path, dir);
        setChildren((c) => ({ ...c, [dir]: entries }));
      } catch (err) {
        setChildren((c) => ({ ...c, [dir]: { error: errorMessage(err) } }));
      }
    },
    [root.path],
  );

  // Reload every expanded folder when files change through Studio (save, rename, commands).
  useEffect(() => {
    expanded.forEach((dir) => void load(dir));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, load]);

  const toggle = (dir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        void load(dir);
      }
      return next;
    });
  };

  const parentForNew = () => {
    if (!selected) return "";
    const entry = Object.values(children)
      .flatMap((v) => (Array.isArray(v) ? v : []))
      .find((e) => e.path === selected);
    return entry?.kind === "dir" ? entry.path : dirname(selected);
  };

  const startNew = (kind: "file" | "dir") => {
    const parent = parentForNew();
    setExpanded((prev) => new Set(prev).add(parent));
    void load(parent);
    setDraft({ kind, parent });
  };

  const commitDraft = async (name: string) => {
    if (!draft) return;
    const problem = validName(name);
    if (problem) {
      notify({ tone: "warning", title: problem });
      return;
    }
    try {
      if (draft.kind === "rename") {
        const to = join(dirname(draft.path), name.trim());
        if (to !== draft.path) {
          await renameEntry(root.path, draft.path, to);
          useStudio.getState().renamePaths(draft.path, to);
          setSelected(to);
        }
      } else {
        const path = join(draft.parent, name.trim());
        await createEntry(root.path, path, draft.kind === "dir");
        useStudio.getState().touch();
        setSelected(path);
        if (draft.kind === "file") void useStudio.getState().openFile(path);
      }
      setDraft(null);
    } catch (err) {
      notify({ tone: "error", title: "Could not complete that", description: errorMessage(err) });
    }
  };

  const doTrash = async (entry: DirEntry) => {
    try {
      await trashEntry(root.path, entry.path);
      useStudio.getState().dropPaths(entry.path);
      notify({ tone: "success", title: `Moved ${entry.name} to the Recycle Bin` });
    } catch (err) {
      notify({ tone: "error", title: `Could not delete ${entry.name}`, description: errorMessage(err) });
    } finally {
      setConfirmTrash(null);
    }
  };

  const renderDir = (dir: string, depth: number) => {
    const list = children[dir];
    if (list === undefined || list === "loading") {
      return (
        <div className="tree__status" style={{ paddingLeft: 12 + depth * 12 }}>
          <Spinner label="Loading folder" />
        </div>
      );
    }
    if ("error" in list) {
      return (
        <p className="tree__status tree__status--error" style={{ paddingLeft: 12 + depth * 12 }}>
          {list.error}
        </p>
      );
    }
    const newHere = draft && draft.kind !== "rename" && draft.parent === dir;
    return (
      <ul role="group" className="tree__group">
        {newHere && (
          <li>
            <NameInput depth={depth} icon={draft.kind === "dir" ? "dir" : "file"} initial="" onCommit={commitDraft} onCancel={() => setDraft(null)} />
          </li>
        )}
        {list.map((entry) => {
          const open = expanded.has(entry.path);
          if (draft?.kind === "rename" && draft.path === entry.path) {
            return (
              <li key={entry.path}>
                <NameInput depth={depth} icon={entry.kind} initial={entry.name} onCommit={commitDraft} onCancel={() => setDraft(null)} />
              </li>
            );
          }
          return (
            <li key={entry.path} role="treeitem" aria-expanded={entry.kind === "dir" ? open : undefined} aria-selected={selected === entry.path}>
              <TreeRow
                entry={entry}
                depth={depth}
                open={open}
                selected={selected === entry.path}
                onActivate={() => {
                  setSelected(entry.path);
                  if (entry.kind === "dir") toggle(entry.path);
                  else void useStudio.getState().openFile(entry.path);
                }}
                onRename={() => setDraft({ kind: "rename", path: entry.path })}
                onTrash={() => setConfirmTrash(entry)}
              />
              {entry.kind === "dir" && open && renderDir(entry.path, depth + 1)}
            </li>
          );
        })}
        {list.length === 0 && !newHere && (
          <li className="tree__status" style={{ paddingLeft: 12 + depth * 12 }}>
            Empty
          </li>
        )}
      </ul>
    );
  };

  const trashTabDirty = confirmTrash
    ? useStudio.getState().tabs.some((t) => (t.path === confirmTrash.path || t.path.startsWith(`${confirmTrash.path}/`)) && isDirty(t))
    : false;

  return (
    <div className="studio-side__section">
      <div className="studio-side__head">
        <span className="studio-side__title" title={root.path}>
          {root.name}
        </span>
        <IconButton label="New file" onClick={() => startNew("file")}>
          <FilePlus size={15} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="New folder" onClick={() => startNew("dir")}>
          <FolderPlus size={15} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="Refresh files" onClick={() => useStudio.getState().touch()}>
          <RefreshCw size={14} strokeWidth={1.6} />
        </IconButton>
      </div>
      <div className="tree" role="tree" aria-label={`Files in ${root.name}`}>
        {renderDir("", 0)}
      </div>
      <Dialog open={confirmTrash !== null} onClose={() => setConfirmTrash(null)} label="Move to Recycle Bin">
        {confirmTrash && (
          <div className="auth">
            <h2 className="auth__title">Move {confirmTrash.name} to the Recycle Bin?</h2>
            <p className="muted">
              {confirmTrash.kind === "dir" ? "The folder and everything in it" : "The file"} can be restored from the Recycle Bin.
              {trashTabDirty && " Unsaved changes in open tabs will be lost."}
            </p>
            <div className="button-row">
              <Button variant="danger" onClick={() => void doTrash(confirmTrash)}>
                Move to Recycle Bin
              </Button>
              <Button onClick={() => setConfirmTrash(null)}>Cancel</Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

function TreeRow({
  entry,
  depth,
  open,
  selected,
  onActivate,
  onRename,
  onTrash,
}: {
  entry: DirEntry;
  depth: number;
  open: boolean;
  selected: boolean;
  onActivate: () => void;
  onRename: () => void;
  onTrash: () => void;
}) {
  const active = useStudio((s) => s.activePath === entry.path);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "F2") {
      e.preventDefault();
      onRename();
    } else if (e.key === "Delete") {
      e.preventDefault();
      onTrash();
    }
  };
  const Icon = entry.kind === "dir" ? (open ? FolderOpen : Folder) : File;
  return (
    <div className="tree__row" data-selected={selected || undefined} data-active={active || undefined}>
      <button type="button" className="tree__item" style={{ paddingLeft: 8 + depth * 12 }} onClick={onActivate} onKeyDown={onKey}>
        <ChevronRight size={13} strokeWidth={1.75} className="tree__chevron" data-open={open || undefined} data-hidden={entry.kind === "file" || undefined} aria-hidden />
        <Icon size={14} strokeWidth={1.5} className="tree__icon" aria-hidden />
        <span className="tree__name">{entry.name}</span>
      </button>
      <span className="tree__actions">
        <IconButton label={`Rename ${entry.name}`} onClick={onRename}>
          <Pencil size={13} strokeWidth={1.6} />
        </IconButton>
        <IconButton label={`Delete ${entry.name}`} onClick={onTrash}>
          <Trash2 size={13} strokeWidth={1.6} />
        </IconButton>
      </span>
    </div>
  );
}

function NameInput({
  depth,
  icon,
  initial,
  onCommit,
  onCancel,
}: {
  depth: number;
  icon: "file" | "dir";
  initial: string;
  onCommit: (name: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const Icon = icon === "dir" ? Folder : File;
  return (
    <div className="tree__row tree__row--edit" style={{ paddingLeft: 8 + depth * 12 + 17 }}>
      <Icon size={14} strokeWidth={1.5} className="tree__icon" aria-hidden />
      <input
        className="input input--sm tree__input"
        aria-label={initial ? `New name for ${basename(initial)}` : icon === "dir" ? "New folder name" : "New file name"}
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => {
          const dot = e.target.value.lastIndexOf(".");
          e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") void onCommit(value);
          if (e.key === "Escape") onCancel();
        }}
        onBlur={onCancel}
      />
    </div>
  );
}
