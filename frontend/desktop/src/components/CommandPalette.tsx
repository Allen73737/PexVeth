import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Monitor, Moon, Search, Sun } from "lucide-react";
import { Dialog, Kbd } from "@pexveth/shared-ui";
import { WORKSPACES } from "../navigation/workspaces";
import { useLayout } from "../stores/layout";

export interface PaletteCommand {
  id: string;
  title: string;
  hint?: string;
  icon?: ReactNode;
  shortcut?: string;
  run: () => void;
}

/** Case-insensitive subsequence match, scored so that prefix and word-start hits rank first. */
export function scoreCommand(query: string, title: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = title.toLowerCase();
  if (t.startsWith(q)) return 100;
  const wordStart = t.split(/\s+/).some((w) => w.startsWith(q));
  if (wordStart) return 80;
  if (t.includes(q)) return 60;
  let i = 0;
  for (const ch of t) if (ch === q[i]) i++;
  return i === q.length ? 20 : 0;
}

function useCommands(): PaletteCommand[] {
  const setActive = useLayout((s) => s.setActiveWorkspace);
  const setTheme = useLayout((s) => s.setTheme);
  return useMemo(
    () => [
      ...WORKSPACES.map((w) => {
        const Icon = w.icon;
        return {
          id: `go.${w.id}`,
          title: `Go to ${w.label}`,
          hint: w.summary,
          icon: <Icon size={15} strokeWidth={1.6} />,
          shortcut: `Ctrl+${w.index}`,
          run: () => setActive(w.id),
        };
      }),
      { id: "theme.dark", title: "Theme: Dark", icon: <Moon size={15} />, run: () => setTheme("dark") },
      { id: "theme.light", title: "Theme: Light", icon: <Sun size={15} />, run: () => setTheme("light") },
      { id: "theme.system", title: "Theme: Match system", icon: <Monitor size={15} />, run: () => setTheme("system") },
    ],
    [setActive, setTheme],
  );
}

export function CommandPalette() {
  const open = useLayout((s) => s.paletteOpen);
  const setOpen = useLayout((s) => s.setPaletteOpen);
  const close = () => setOpen(false);
  return (
    <Dialog open={open} onClose={close} label="Command palette">
      <PaletteBody onDone={close} />
    </Dialog>
  );
}

function PaletteBody({ onDone }: { onDone: () => void }) {
  const commands = useCommands();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  const results = useMemo(
    () =>
      commands
        .map((c) => ({ c, score: Math.max(scoreCommand(query, c.title), scoreCommand(query, c.hint ?? "") / 2) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((r) => r.c),
    [commands, query],
  );
  const selected = Math.min(cursor, Math.max(results.length - 1, 0));

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    cmd.run();
    onDone();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((selected + 1) % Math.max(results.length, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((selected - 1 + results.length) % Math.max(results.length, 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(results[selected]);
    }
  };

  return (
    <div className="palette">
      <div className="palette__input">
        <Search size={15} strokeWidth={1.75} />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={results[selected] ? `cmd-${results[selected].id}` : undefined}
          placeholder="Type a command or workspace…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <ul className="palette__list" id="palette-list" role="listbox" aria-label="Commands">
        {results.length === 0 && <li className="palette__empty">No matching commands</li>}
        {results.map((cmd, i) => (
          <li
            key={cmd.id}
            id={`cmd-${cmd.id}`}
            role="option"
            aria-selected={i === selected}
            className="palette__item"
            onMouseMove={() => setCursor(i)}
            onClick={() => execute(cmd)}
          >
            <span className="palette__icon">{cmd.icon}</span>
            <span className="palette__title">{cmd.title}</span>
            {cmd.hint && <span className="palette__hint">{cmd.hint}</span>}
            {cmd.shortcut && <Kbd keys={cmd.shortcut} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
