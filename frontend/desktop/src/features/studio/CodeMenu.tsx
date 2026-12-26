import { useEffect, useState, type FormEvent } from "react";
import { Braces, CircleAlert, Copy, X } from "lucide-react";
import { Button, Dialog, IconButton } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { usePopup } from "./CompletionMenu";
import { rename, useRename } from "./intelligence";
import { enterFolder, retry, serverFor, SERVERS, useCode, type Problem } from "./lsp";
import { errorMessage } from "./native";
import { useStudio } from "./store";

const ORDER = { error: 0, warning: 1, info: 2 } as const;
const open = (path: string, line: number) => void useStudio.getState().openFile(path, line + 1);

/** Problems found in the code, and whether the language server for the open file is running. */
export function CodeMenu() {
  const root = useStudio((s) => s.root);
  const active = useStudio((s) => s.activePath);
  const { servers, problems } = useCode();
  const { open: shown, setOpen, box } = usePopup();
  const trusted = root?.trusted ? root.path : null;
  // Servers belong to one folder: opening another, or none, ends them.
  useEffect(() => {
    enterFolder(trusted);
    return () => enterFolder(null);
  }, [trusted]);

  const server = active ? serverFor(active) : null;
  const state = server ? servers[server.id] : undefined;
  const all = Object.entries(problems)
    .flatMap(([path, list]) => list.map((p): Problem & { path: string } => ({ ...p, path })))
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || Number(b.path === active) - Number(a.path === active) || a.path.localeCompare(b.path) || a.range.start.line - b.range.start.line);
  const errors = all.filter((p) => p.severity === "error").length;
  if (!server && !all.length) return null;
  const label = errors ? `${errors} error${errors === 1 ? "" : "s"}` : all.length ? `${all.length} note${all.length === 1 ? "" : "s"}` : !trusted ? "off" : state?.state === "ready" ? "no problems" : state?.state === "missing" ? "not installed" : state?.state === "failed" ? "stopped" : "starting";

  return (
    <div className="studio-complete" ref={box}>
      <button type="button" className={`studio-bar__item${errors || state?.state === "failed" ? " studio-bar__item--warn" : ""}`} aria-expanded={shown} onClick={() => setOpen(!shown)}>
        {errors ? <CircleAlert size={13} strokeWidth={1.6} aria-hidden /> : <Braces size={13} strokeWidth={1.6} aria-hidden />} Code: {label}
      </button>
      {shown && (
        <div className="studio-complete__menu" role="group" aria-label="Code intelligence">
          {all.length > 0 && (
            <ul className="code-list" aria-label="Problems">
              {all.slice(0, 200).map((p, i) => (
                <li key={i}>
                  <button type="button" data-severity={p.severity} onClick={() => (open(p.path, p.range.start.line), setOpen(false))}>
                    <span>{p.message}</span>
                    <span className="muted">
                      {p.path}:{p.range.start.line + 1}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {server && !trusted && <p className="field__hint">Code intelligence runs a program in this folder, so it needs your trust. Open the terminal or Source control to trust it.</p>}
          {server && trusted && state?.state === "missing" && (
            <>
              <p className="field__hint">{server.name} needs its language server, a free program that runs on this PC. Your code isn't sent anywhere. To install it, run this in the terminal:</p>
              <div className="agent-change__row">
                <code className="pv-selectable code-install">{server.install}</code>
                <IconButton label="Copy the command" onClick={() => void navigator.clipboard.writeText(server.install)}>
                  <Copy size={13} />
                </IconButton>
              </div>
            </>
          )}
          {server && state?.state === "failed" && <p className="auth__error">{server.name}: {state.note ?? "it stopped."}</p>}
          {server && (state?.state === "missing" || state?.state === "failed") && (
            <Button size="sm" onClick={() => retry(server.id)}>
              {state.state === "missing" ? "I installed it" : "Start it again"}
            </Button>
          )}
          {server && state?.state === "ready" && (
            <p className="field__hint">
              Point at a name for help. <kbd>F12</kbd> or <kbd>Ctrl</kbd>+click goes to where it is defined, <kbd>Shift</kbd>+<kbd>F12</kbd> finds its uses, <kbd>F2</kbd> renames it everywhere.
            </p>
          )}
          {!server && <p className="field__hint">Works with {SERVERS.map((s) => s.name).join(", ")}.</p>}
        </div>
      )}
    </div>
  );
}

/** Where a name is used, above the bottom bar. */
export function UsesPanel() {
  const uses = useCode((s) => s.uses);
  if (!uses) return null;
  const inside = uses.places.filter((p) => p.path !== null);
  return (
    <section className="uses" aria-label={`Uses of ${uses.name}`}>
      <div className="studio-side__head">
        <span className="studio-side__title">
          {inside.length ? `${inside.length} use${inside.length === 1 ? "" : "s"} of ${uses.name}` : `No uses of ${uses.name} found in this folder`}
        </span>
        <IconButton label="Close uses" onClick={() => useCode.setState({ uses: null })}>
          <X size={13} />
        </IconButton>
      </div>
      <ul className="code-list">
        {inside.map((p, i) => (
          <li key={i}>
            <button type="button" onClick={() => open(p.path!, p.range.start.line)}>
              {p.path}:{p.range.start.line + 1}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RenameDialog() {
  const asking = useRename((s) => s.asking);
  const close = () => useRename.setState({ asking: null });
  return (
    <Dialog open={!!asking} onClose={close} label="Rename">
      {asking && <RenameForm key={`${asking.path}:${asking.position.line}:${asking.position.character}`} {...asking} onClose={close} />}
    </Dialog>
  );
}

function RenameForm({ path, position, name, onClose }: NonNullable<ReturnType<typeof useRename.getState>["asking"]> & { onClose: () => void }) {
  const [next, setNext] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { files, places } = await rename(path, position, next.trim());
      notify({ tone: "success", title: `Renamed in ${places} place${places === 1 ? "" : "s"}`, description: `${files} file${files === 1 ? " is" : "s are"} open with the change. Look it over, then save.` });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <form className="auth" onSubmit={(e) => void submit(e)}>
      <h2 className="auth__title">Rename {name}</h2>
      <input className="input" aria-label="New name" autoFocus spellCheck={false} value={next} onChange={(e) => setNext(e.target.value)} onFocus={(e) => e.target.select()} />
      <p className="muted">Every use in this folder changes. The files open here first, unsaved, so you can check them.</p>
      {error && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={busy || !next.trim() || next.trim() === name}>
          {busy ? "Renaming…" : "Rename"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
