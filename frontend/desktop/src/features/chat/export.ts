import type { ConversationDetail } from "@pexveth/api-contracts";

/** A conversation as a self-contained Markdown document. Failed answers are marked, not hidden. */
export function conversationToMarkdown(detail: ConversationDetail): string {
  const { conversation, messages } = detail;
  const lines = [`# ${conversation.title}`, "", `_Exported from PexVeth on ${new Date().toLocaleString()}_`, ""];
  for (const m of messages) {
    if (m.role === "system") continue;
    const who = m.role === "user" ? "You" : `Assistant${m.modelRef ? ` (${m.modelRef})` : ""}`;
    lines.push(`## ${who}`, "");
    lines.push(m.content || "_(no text)_");
    if (m.status === "cancelled") lines.push("", "_Stopped before it finished._");
    if (m.status === "error") lines.push("", `_The answer failed${m.errorCode ? ` (${m.errorCode})` : ""}._`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** A filename-safe version of the title. */
export function exportFileName(title: string): string {
  const printable = [...title].filter((c) => c.charCodeAt(0) > 31).join("");
  const base = printable.replace(/[<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "chat";
  return `${base}.md`;
}
