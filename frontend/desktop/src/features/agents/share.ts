/** Agents as files, for another PC or a friend. Memories, notes and schedules are private and stay out. */
import { AgentInputSchema, PRIVILEGED_AGENT_TOOLS, type Agent, type AgentInput } from "@pexveth/api-contracts";

const MAX_CHARS = 100_000;

export function toShareFile(a: Agent): string {
  const { name, description, instructions, icon, color, tools, starters } = a;
  return JSON.stringify({ pexvethAgent: 1, name, description, instructions, icon, color, tools, starters }, null, 2);
}

/**
 * Reads a shared agent for the user to review. Whoever wrote the file can't hand themselves the PC,
 * the user's mail, calendar, MCP servers or a paid model: those are left for the user to switch on.
 */
export function fromShareFile(text: string): AgentInput {
  const bad = new Error("That file is not a PexVeth agent.");
  if (text.length > MAX_CHARS) throw bad;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw bad;
  }
  if (!value || typeof value !== "object" || !("pexvethAgent" in value)) throw bad;
  const parsed = AgentInputSchema.safeParse({ ...value, modelRef: "auto", routine: null });
  if (!parsed.success) throw bad;
  return { ...parsed.data, tools: parsed.data.tools.filter((t) => !PRIVILEGED_AGENT_TOOLS.includes(t)) };
}

export function downloadText(name: string, text: string, type = "application/json"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** A title as a file name. */
export const fileName = (title: string, extension: string) => `${title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "agent"}.${extension}`;
