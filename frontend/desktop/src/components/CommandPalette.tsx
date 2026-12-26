import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Library, Link2, MessageSquare, MessageSquarePlus, Monitor, Moon, Search, Settings2, Sun, Wand2, Wrench } from "lucide-react";
import type { Skill } from "@pexveth/api-contracts";
import { Dialog, Kbd } from "@pexveth/shared-ui";
import { startAgentChat, useAgents } from "../features/agents/api";
import { AgentAvatar } from "../features/agents/Avatar";
import { chatKeys, listConversations } from "../features/chat/api";
import { useChat } from "../features/chat/store";
import { listSkills, skillKeys } from "../features/extensions/api";
import { SkillRunner } from "../features/extensions/SkillRunner";
import { WORKSPACES } from "../navigation/workspaces";
import { BACKEND_URL } from "../services/backend";
import { useLayout, type SettingsSectionId } from "../stores/layout";
import { notify } from "../stores/notifications";
import { useSession } from "../stores/session";

export interface PaletteCommand {
  id: string;
  title: string;
  hint?: string;
  icon?: ReactNode;
  shortcut?: string;
  /** Extra words that should match (not shown). */
  keywords?: string;
  /** Recent chats only appear for an empty query up to this rank; all of them match when typing. */
  quiet?: boolean;
  run: () => void;
}

const SETTINGS: { id: SettingsSectionId; label: string }[] = [
  { id: "account", label: "Account" },
  { id: "appearance", label: "Appearance" },
  { id: "providers", label: "Providers and keys" },
  { id: "computer", label: "Agents on this PC" },
  { id: "local-models", label: "Local models (Ollama)" },
  { id: "shortcuts", label: "Keyboard shortcuts" },
  { id: "updates", label: "Updates" },
  { id: "sync", label: "Sync" },
  { id: "storage", label: "Storage" },
  { id: "background", label: "Background" },
  { id: "diagnostics", label: "Diagnostics" },
];
const RECENT_WHEN_EMPTY = 5;
const MAX_RESULTS = 60;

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

function useCommands(onSkill: (s: Skill) => void): PaletteCommand[] {
  const setActive = useLayout((s) => s.setActiveWorkspace);
  const setTheme = useLayout((s) => s.setTheme);
  const openSettings = useLayout((s) => s.openSettings);
  const toolsEnabled = useChat((s) => s.toolsEnabled);
  const signedIn = useSession((s) => s.status === "signed_in");
  // Shares the Chat and Skills caches, so opening the palette rarely costs a request.
  const chats = useQuery({ queryKey: chatKeys.list, queryFn: listConversations, enabled: signedIn, staleTime: 30_000 });
  const skills = useQuery({ queryKey: skillKeys.list, queryFn: listSkills, enabled: signedIn, staleTime: 30_000 });
  const agents = useAgents();
  const queryClient = useQueryClient();

  return useMemo(
    () => [
      {
        id: "chat.new",
        title: "New chat",
        icon: <MessageSquarePlus size={15} strokeWidth={1.6} />,
        keywords: "start conversation",
        run: () => {
          useChat.getState().setActive(null);
          setActive("chat");
        },
      },
      {
        id: "chat.tools",
        title: toolsEnabled ? "Turn agent tools off" : "Turn agent tools on",
        hint: toolsEnabled ? "Replies stop using tools" : "Let replies search chats, calculate and fetch pages (with approval)",
        icon: <Wrench size={15} strokeWidth={1.6} />,
        keywords: "tools agent",
        run: () => {
          useChat.getState().setToolsEnabled(!toolsEnabled);
          notify({ tone: "success", title: toolsEnabled ? "Agent tools off" : "Agent tools on" });
        },
      },
      ...(agents.data ?? []).map((a) => ({
        id: `agent.${a.id}`,
        title: `Chat with ${a.name}`,
        hint: a.description || undefined,
        icon: <AgentAvatar agent={a} size={20} />,
        keywords: "agent",
        run: () => void startAgentChat(a, queryClient),
      })),
      ...(skills.data ?? []).map((s) => ({
        id: `skill.${s.id}`,
        title: `Use skill: ${s.name}`,
        hint: s.description || undefined,
        icon: <Wand2 size={15} strokeWidth={1.6} />,
        keywords: "skill prompt template",
        run: () => onSkill(s),
      })),
      ...[...(chats.data ?? [])]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
        .map((c, i) => ({
          id: `open.${c.id}`,
          title: `Open chat: ${c.title}`,
          hint: c.pinned ? "Pinned" : undefined,
          icon: <MessageSquare size={15} strokeWidth={1.6} />,
          keywords: "conversation",
          quiet: i >= RECENT_WHEN_EMPTY,
          run: () => {
            useChat.getState().setActive(c.id);
            setActive("chat");
          },
        })),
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
      {
        id: "models.browse",
        title: "Browse models",
        hint: "Compare context, price and capabilities",
        icon: <Library size={15} strokeWidth={1.6} />,
        keywords: "model catalog pricing vision tools",
        run: () => useLayout.getState().setModelBrowserOpen(true),
      },
      ...SETTINGS.map((s) => ({
        id: `settings.${s.id}`,
        title: `Settings: ${s.label}`,
        icon: <Settings2 size={15} strokeWidth={1.6} />,
        quiet: true,
        run: () => openSettings(s.id),
      })),
      {
        id: "api.copy-base",
        title: "Copy API base URL",
        hint: `${BACKEND_URL}/openai/v1`,
        icon: <Link2 size={15} strokeWidth={1.6} />,
        keywords: "openai endpoint gateway",
        quiet: true,
        run: () => {
          void navigator.clipboard
            ?.writeText(`${BACKEND_URL}/openai/v1`)
            .then(() => notify({ tone: "success", title: "API base URL copied" }))
            .catch(() => notify({ tone: "error", title: "Could not copy", description: "Clipboard access was refused." }));
        },
      },
      { id: "theme.dark", title: "Theme: Dark", icon: <Moon size={15} />, run: () => setTheme("dark") },
      { id: "theme.light", title: "Theme: Light", icon: <Sun size={15} />, run: () => setTheme("light") },
      { id: "theme.system", title: "Theme: Match system", icon: <Monitor size={15} />, run: () => setTheme("system") },
    ],
    [setActive, setTheme, openSettings, toolsEnabled, skills.data, chats.data, agents.data, queryClient, onSkill],
  );
}

/** Ranks commands for a query; quiet commands only show once the user types. */
export function rankCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const empty = !query.trim();
  return commands
    .filter((c) => !(empty && c.quiet))
    .map((c, i) => ({
      c,
      i,
      score: Math.max(scoreCommand(query, c.title), scoreCommand(query, c.hint ?? "") / 2, scoreCommand(query, c.keywords ?? "") / 2),
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, MAX_RESULTS)
    .map((r) => r.c);
}

export function CommandPalette() {
  const open = useLayout((s) => s.paletteOpen);
  const setOpen = useLayout((s) => s.setPaletteOpen);
  const close = () => setOpen(false);
  const [skill, setSkill] = useState<Skill | null>(null);
  return (
    <>
      <Dialog open={open} onClose={close} label="Command palette">
        {open && <PaletteBody onDone={close} onSkill={setSkill} />}
      </Dialog>
      <SkillRunner skill={skill} onClose={() => setSkill(null)} />
    </>
  );
}

function PaletteBody({ onDone, onSkill }: { onDone: () => void; onSkill: (s: Skill) => void }) {
  const commands = useCommands(onSkill);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  const results = useMemo(() => rankCommands(commands, query), [commands, query]);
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
          placeholder="Type a command, chat, skill or workspace…"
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
