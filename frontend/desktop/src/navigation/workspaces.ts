import {
  Blocks,
  BookOpenText,
  Bot,
  Cable,
  FolderKanban,
  MessagesSquare,
  Settings,
  SquareTerminal,
  Waypoints,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { WorkspaceId } from "@pexveth/shared-types";

export interface WorkspaceDef {
  id: WorkspaceId;
  label: string;
  /** One-line purpose, shown in the command palette and workspace header. */
  summary: string;
  icon: LucideIcon;
  /** Ctrl+<n> shortcut index. */
  index: number;
  /** Rail section: the three products first, then shared areas. */
  group: "product" | "platform";
}

export const WORKSPACES: readonly WorkspaceDef[] = [
  { id: "chat", label: "Chat", summary: "Multi-model chat with search and file attachments", icon: MessagesSquare, index: 1, group: "product" },
  { id: "studio", label: "Studio", summary: "Project editor with Git, terminal and a reviewing assistant", icon: SquareTerminal, index: 2, group: "product" },
  { id: "api", label: "API", summary: "OpenAI-compatible gateway, API keys and usage", icon: Waypoints, index: 3, group: "product" },
  { id: "projects", label: "Projects", summary: "Group chats and give them shared instructions", icon: FolderKanban, index: 4, group: "platform" },
  { id: "agents", label: "Agents", summary: "Your own AI agents, with personality, tools, memory and routines", icon: Bot, index: 5, group: "platform" },
  { id: "workflows", label: "Workflows", summary: "Automations: triggers, AI, web requests and email joined on a canvas", icon: Workflow, index: 6, group: "platform" },
  { id: "knowledge", label: "Knowledge", summary: "One search over everything you have, with cited answers, and notes from meetings", icon: BookOpenText, index: 7, group: "platform" },
  { id: "extensions", label: "Extensions", summary: "Skills: reusable prompts with fill-in fields", icon: Blocks, index: 8, group: "platform" },
  { id: "integrations", label: "Integrations", summary: "Live status of providers, runtimes and the API", icon: Cable, index: 9, group: "platform" },
  { id: "settings", label: "Settings", summary: "Appearance, providers, security and diagnostics", icon: Settings, index: 0, group: "platform" },
];

export function getWorkspace(id: WorkspaceId): WorkspaceDef {
  const ws = WORKSPACES.find((w) => w.id === id);
  if (!ws) throw new Error(`unknown workspace: ${id}`);
  return ws;
}
