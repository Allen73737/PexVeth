import {
  Blocks,
  Bot,
  Cable,
  FolderKanban,
  MessagesSquare,
  Settings,
  SquareTerminal,
  Waypoints,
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
  { id: "chat", label: "Chat", summary: "Multi-model chat, research and file analysis", icon: MessagesSquare, index: 1, group: "product" },
  { id: "studio", label: "Studio", summary: "Agentic IDE: editor, terminal, Git and coding agents", icon: SquareTerminal, index: 2, group: "product" },
  { id: "api", label: "API", summary: "Unified AI gateway, API keys, usage and playground", icon: Waypoints, index: 3, group: "product" },
  { id: "projects", label: "Projects", summary: "Projects shared across Chat, Studio and agents", icon: FolderKanban, index: 4, group: "platform" },
  { id: "agents", label: "Agents", summary: "Agent Control Center: running agents, logs, approvals", icon: Bot, index: 5, group: "platform" },
  { id: "extensions", label: "Extensions", summary: "Skills, MCP servers and extensions", icon: Blocks, index: 6, group: "platform" },
  { id: "integrations", label: "Integrations", summary: "Connected services and custom connections", icon: Cable, index: 7, group: "platform" },
  { id: "settings", label: "Settings", summary: "Appearance, providers, security and diagnostics", icon: Settings, index: 8, group: "platform" },
];

export function getWorkspace(id: WorkspaceId): WorkspaceDef {
  const ws = WORKSPACES.find((w) => w.id === id);
  if (!ws) throw new Error(`unknown workspace: ${id}`);
  return ws;
}
