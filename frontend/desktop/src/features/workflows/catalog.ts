import {
  AppWindow,
  Bot,
  Braces,
  CalendarClock,
  Globe,
  Hand,
  Inbox,
  ListChecks,
  Mail,
  MailOpen,
  MessageSquarePlus,
  Palette,
  Play,
  Repeat,
  Sparkles,
  Split,
  Timer,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import type { WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeType } from "@pexveth/api-contracts";

export interface StepKind {
  type: WorkflowNodeType;
  label: string;
  /** One line, shown in the add menu. */
  about: string;
  icon: LucideIcon;
  group: "Start" | "Think" | "Logic" | "Act";
  /** Settings a new step starts with. */
  config: () => Record<string, unknown>;
}

export const STEP_KINDS: StepKind[] = [
  { type: "trigger.manual", label: "Run by hand", about: "Starts when you press Run", icon: Play, group: "Start", config: () => ({}) },
  { type: "trigger.schedule", label: "On a schedule", about: "Every few minutes, or daily at a time", icon: CalendarClock, group: "Start", config: () => ({ mode: "daily", time: "08:00" }) },
  { type: "trigger.webhook", label: "Webhook", about: "Starts when another app calls its secret address", icon: Webhook, group: "Start", config: () => ({}) },
  { type: "trigger.email", label: "New email", about: "Starts for each new message that matches", icon: Inbox, group: "Start", config: () => ({}) },
  { type: "ai", label: "Ask AI", about: "A model answers a prompt", icon: Sparkles, group: "Think", config: () => ({ prompt: "", model: "auto", json: false }) },
  { type: "agent", label: "Ask an agent", about: "One of your agents answers, as itself", icon: Bot, group: "Think", config: () => ({ agentId: "", prompt: "" }) },
  { type: "condition", label: "If", about: "Goes one way on Yes, another on No", icon: Split, group: "Logic", config: () => ({ left: "", op: "contains", right: "" }) },
  { type: "set", label: "Set fields", about: "Shape data for later steps", icon: ListChecks, group: "Logic", config: () => ({ fields: [{ key: "value", value: "" }], parseJson: false }) },
  { type: "each", label: "Repeat for each", about: "Does the next steps once for every item in a list", icon: Repeat, group: "Logic", config: () => ({ list: "", limit: 50, keepGoing: false }) },
  { type: "code", label: "Run code", about: "A little JavaScript, in a sandbox", icon: Braces, group: "Logic", config: () => ({ code: "// data holds the earlier results, for example data.trigger\nreturn data;" }) },
  { type: "wait", label: "Wait", about: "Pause for some minutes", icon: Timer, group: "Logic", config: () => ({ minutes: 10 }) },
  { type: "approval", label: "Ask me first", about: "Pauses until you approve", icon: Hand, group: "Logic", config: () => ({ message: "" }) },
  { type: "http", label: "Web request", about: "Call any web address or API", icon: Globe, group: "Act", config: () => ({ method: "GET", url: "", headers: [] }) },
  { type: "browser", label: "Use a website", about: "Does on a website what you show it once", icon: AppWindow, group: "Act", config: () => ({ actions: [] }) },
  { type: "email.list", label: "Read inbox", about: "Lists recent messages", icon: MailOpen, group: "Act", config: () => ({ unread: false, days: 1, limit: 10 }) },
  { type: "email.send", label: "Send email", about: "Asks you first unless the address is pre-approved", icon: Mail, group: "Act", config: () => ({ to: "", subject: "", body: "", sendWithoutAsking: [] }) },
  { type: "picture", label: "Make a picture", about: "Draws what you describe and puts it in a new chat", icon: Palette, group: "Act", config: () => ({ prompt: "", maker: "", shape: "square", title: "" }) },
  { type: "chat.post", label: "Post to chat", about: "Saves a result as a new chat", icon: MessageSquarePlus, group: "Act", config: () => ({ title: "", content: "" }) },
];

/** The two ways on from a step that has them, with what each is called. */
export const WAYS: Partial<Record<WorkflowNodeType, [branch: Branch, label: string, title: string][]>> = {
  condition: [
    ["true", "Yes", "Yes: drag to the next step"],
    ["false", "No", "No: drag to the next step"],
  ],
  each: [
    ["each", "Each", "For each item: drag to the first step"],
    ["done", "Then", "Afterwards: drag to the next step"],
  ],
};
export type Branch = NonNullable<WorkflowEdge["branch"]>;
export const wayLabel = (branch: Branch) => Object.values(WAYS).flat().find((w) => w[0] === branch)?.[1] ?? branch;

export const kindOf = (type: WorkflowNodeType): StepKind => STEP_KINDS.find((k) => k.type === type) ?? STEP_KINDS[0]!;
export const isTriggerType = (type: WorkflowNodeType) => type.startsWith("trigger.");

/** A key placeholders can use, from the step's name: "Summarise mail" → summarise_mail, unique in the graph. */
export function keyFor(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "s_$1")
      .slice(0, 32) || "step";
  const safe = base === "trigger" ? "trigger_step" : base;
  if (!taken.has(safe)) return safe;
  for (let i = 2; ; i++) if (!taken.has(`${safe}_${i}`)) return `${safe}_${i}`;
}

let counter = 0;
export function newNode(type: WorkflowNodeType, graph: WorkflowGraph, at: { x: number; y: number }): WorkflowNode {
  const kind = kindOf(type);
  const taken = new Set(graph.nodes.map((n) => n.key));
  const ids = new Set(graph.nodes.map((n) => n.id));
  let id: string;
  do id = `n${Date.now().toString(36)}${(counter++).toString(36)}`;
  while (ids.has(id));
  return { id, key: isTriggerType(type) ? "trigger" : keyFor(kind.label, taken), name: kind.label, type, x: Math.round(at.x), y: Math.round(at.y), config: kind.config() } as WorkflowNode;
}

const n = (id: string, type: WorkflowNodeType, key: string, name: string, x: number, y: number, config: Record<string, unknown>) => ({ id, type, key, name, x, y, config }) as WorkflowNode;
const e = (from: string, to: string, branch?: Branch): WorkflowEdge => ({ from, to, ...(branch ? { branch } : {}) });

export interface Template {
  id: string;
  name: string;
  about: string;
  graph: WorkflowGraph;
}

/** Starting points. Each is a complete, working workflow once its accounts and addresses are filled in. */
export const TEMPLATES: Template[] = [
  { id: "blank", name: "Blank", about: "Start with a Run button and add steps yourself", graph: { nodes: [n("t", "trigger.manual", "trigger", "Run by hand", 60, 160, {})], edges: [] } },
  {
    id: "digest",
    name: "Morning inbox digest",
    about: "Every morning, summarise yesterday's email into a chat",
    graph: {
      nodes: [
        n("t", "trigger.schedule", "trigger", "Every morning", 60, 160, { mode: "daily", time: "08:00" }),
        n("a", "email.list", "inbox", "Read inbox", 340, 160, { unread: true, days: 1, limit: 30 }),
        n("b", "ai", "digest", "Summarise", 620, 160, { prompt: "Summarise these emails for me in short bullet points, most important first. Say which ones need a reply.\n\n{{inbox.messages}}", model: "auto", json: false }),
        n("c", "chat.post", "post", "Post to chat", 900, 160, { title: "Inbox digest", content: "{{digest.text}}" }),
      ],
      edges: [e("t", "a"), e("a", "b"), e("b", "c")],
    },
  },
  {
    id: "watch",
    name: "Website watcher",
    about: "Check a page every hour and tell me when it mentions something",
    graph: {
      nodes: [
        n("t", "trigger.schedule", "trigger", "Every hour", 60, 160, { mode: "interval", minutes: 60 }),
        n("a", "http", "page", "Fetch the page", 340, 160, { method: "GET", url: "https://example.com", headers: [] }),
        n("b", "condition", "found", "Mentions it?", 620, 160, { left: "{{page.body}}", op: "contains", right: "in stock" }),
        n("c", "chat.post", "post", "Tell me", 900, 100, { title: "It's there", content: "The page now mentions what you were waiting for." }),
      ],
      edges: [e("t", "a"), e("a", "b"), e("b", "c", "true")],
    },
  },
  {
    id: "triage",
    name: "Email triage",
    about: "Sort each new email and draft a reply for urgent ones, with your OK before sending",
    graph: {
      nodes: [
        n("t", "trigger.email", "trigger", "New email", 60, 180, {}),
        n("a", "ai", "sort", "Is it urgent?", 340, 180, {
          prompt: 'From: {{trigger.from}}\nSubject: {{trigger.subject}}\n\n{{trigger.text}}\n\nIs this urgent? Answer as {"urgent": true or false, "reason": "...", "reply": "a short polite reply"}.',
          model: "auto",
          json: true,
        }),
        n("b", "condition", "urgent", "Urgent?", 620, 180, { left: "{{sort.json.urgent}}", op: "equals", right: "true" }),
        n("c", "email.send", "reply", "Send the reply", 900, 100, { to: "{{trigger.from}}", subject: "Re: {{trigger.subject}}", body: "{{sort.json.reply}}", sendWithoutAsking: [] }),
        n("d", "chat.post", "note", "Note it", 900, 280, { title: "Email from {{trigger.from}}", content: "{{trigger.subject}}: {{sort.json.reason}}" }),
      ],
      edges: [e("t", "a"), e("a", "b"), e("b", "c", "true"), e("b", "d", "false")],
    },
  },
  {
    id: "pages",
    name: "Read several pages",
    about: "Fetch each web page in a list, summarise it, and post one overview",
    graph: {
      nodes: [
        n("t", "trigger.manual", "trigger", "Run by hand", 60, 200, {}),
        n("a", "each", "page", "For each page", 340, 200, { list: "https://example.com\nhttps://example.org", limit: 20, keepGoing: true }),
        n("b", "http", "fetch", "Fetch it", 620, 100, { method: "GET", url: "{{page.item}}", headers: [] }),
        n("c", "code", "plain", "Keep the text", 900, 100, { code: 'const text = String(data.fetch.body).replace(/<(script|style)[\\s\\S]*?<\\/\\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim();\nreturn text.slice(0, 8000);' }),
        n("d", "ai", "short", "Summarise it", 1180, 100, { prompt: "Summarise this page in two sentences. Start with its address, {{page.item}}.\n\n{{plain.result}}", model: "auto", json: false }),
        n("e", "code", "join", "Put them together", 620, 320, { code: 'return data.page.results.map((r) => r.text ?? `Couldn\'t read ${r.item}: ${r.error}`).join("\\n\\n");' }),
        n("f", "chat.post", "post", "Post to chat", 900, 320, { title: "Pages, summarised", content: "{{join.result}}" }),
      ],
      edges: [e("t", "a"), e("a", "b", "each"), e("b", "c"), e("c", "d"), e("a", "e", "done"), e("e", "f")],
    },
  },
  {
    id: "hook",
    name: "Webhook to AI",
    about: "Another app sends data; AI answers and the result is saved as a chat",
    graph: {
      nodes: [
        n("t", "trigger.webhook", "trigger", "Webhook", 60, 160, {}),
        n("a", "ai", "answer", "Ask AI", 340, 160, { prompt: "Here is data another app sent:\n{{trigger.body}}\n\nExplain what it means in two sentences.", model: "auto", json: false }),
        n("b", "chat.post", "post", "Post to chat", 620, 160, { title: "From the webhook", content: "{{answer.text}}" }),
      ],
      edges: [e("t", "a"), e("a", "b")],
    },
  },
];

export const NODE_W = 220;
export const NODE_H = 84;
