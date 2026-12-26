import { useState } from "react";
import { AppWindow, Bell, BookOpen, Brain, Calculator, CheckCircle2, ChevronDown, Clock, CalendarDays, CloudSun, FolderKanban, Globe, Loader2, Mail, MonitorSmartphone, NotebookPen, Plug, Search, ShieldAlert, Users, Wrench, XCircle } from "lucide-react";
import { Button } from "@pexveth/shared-ui";

/** One tool call as the UI shows it, from a stored message or the live stream. */
export interface ToolCardData {
  id: string;
  name: string;
  arguments: string;
  needsApproval: boolean;
  /** What approving allows, when the arguments don't say it. */
  summary?: string | undefined;
  state: "running" | "waiting" | "done" | "error" | "declined";
  result?: string;
}

const ICONS: Record<string, typeof Wrench> = {
  calculate: Calculator,
  search_chats: Search,
  current_time: Clock,
  list_projects: FolderKanban,
  fetch_url: Globe,
  use_computer: MonitorSmartphone,
  remember: Brain,
  forget: Brain,
  list_notes: NotebookPen,
  read_note: NotebookPen,
  write_note: NotebookPen,
  remind_user: Bell,
  ask_teammate: Users,
  wikipedia: BookOpen,
  weather: CloudSun,
  list_emails: Mail,
  read_email: Mail,
  send_email: Mail,
  read_calendar: CalendarDays,
  browser_open: AppWindow,
  browser_look: AppWindow,
  browser_click: AppWindow,
  browser_type: AppWindow,
  browser_choose: AppWindow,
  browser_back: AppWindow,
};

const LABELS: Record<string, string> = {
  calculate: "Calculated",
  search_chats: "Searched your chats",
  current_time: "Checked the time",
  list_projects: "Read your projects",
  fetch_url: "Fetch web page",
  use_computer: "On this PC",
  remember: "Remembered",
  forget: "Forgot",
  list_notes: "Looked in its notebook",
  read_note: "Read a note",
  write_note: "Wrote a note",
  remind_user: "Set a reminder",
  ask_teammate: "Asked a teammate",
  wikipedia: "Wikipedia",
  weather: "Weather",
  list_emails: "Looked through your inbox",
  read_email: "Read an email",
  send_email: "Send an email",
  read_calendar: "Looked at your calendar",
  browser_open: "Browser: open",
  browser_look: "Browser: read the page",
  browser_click: "Browser: press",
  browser_type: "Browser: fill in",
  browser_choose: "Browser: choose",
  browser_back: "Browser: go back",
};

/** A short, readable form of the arguments: `{"url":"…"}` → `https://…`. */
export function argumentSummary(args: string): string {
  try {
    const parsed = JSON.parse(args || "{}") as Record<string, unknown>;
    const values = Object.values(parsed).filter((v) => typeof v === "string" || typeof v === "number");
    if (values.length === 1) return String(values[0]);
    return Object.entries(parsed)
      .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
      .join(" · ");
  } catch {
    return args;
  }
}

/** True when a tool result is the "user declined" note the server stores. */
export const isDeclined = (result: string | undefined) => !!result?.startsWith("The user declined");

export function ToolCards({
  calls,
  onDecide,
  busy,
}: {
  calls: ToolCardData[];
  /** Present when calls are waiting: called once every waiting call has a decision. */
  onDecide?: (decisions: { id: string; approve: boolean }[]) => void;
  busy?: boolean;
}) {
  const waiting = calls.filter((c) => c.state === "waiting");
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});

  const decide = (id: string, approve: boolean) => {
    const next = { ...decisions, [id]: approve };
    setDecisions(next);
    if (onDecide && waiting.every((c) => c.id in next)) onDecide(waiting.map((c) => ({ id: c.id, approve: next[c.id]! })));
  };

  return (
    <ul className="tools" aria-label="Tools used">
      {calls.map((c) => (
        <ToolCard key={c.id} call={c} decided={decisions[c.id]} onDecide={onDecide && !busy ? (approve) => decide(c.id, approve) : undefined} />
      ))}
    </ul>
  );
}

/** `mcp__files__read_file` → "files · read_file"; built-in tools use their labels. */
export function toolLabel(name: string): string {
  const mcp = /^mcp__([a-z0-9-]+)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]} · ${mcp[2]}` : (LABELS[name] ?? name);
}

/** An email as it will be sent. */
function letter(args: string): string {
  try {
    const m = JSON.parse(args) as { to?: unknown; subject?: unknown; body?: unknown; account?: unknown };
    return `${m.account ? `From: ${String(m.account)}\n` : ""}To: ${[m.to].flat().join(", ")}\nSubject: ${String(m.subject ?? "")}\n\n${String(m.body ?? "")}`;
  } catch {
    return args;
  }
}

function ToolCard({ call, decided, onDecide }: { call: ToolCardData; decided?: boolean; onDecide?: (approve: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[call.name] ?? (call.name.startsWith("mcp__") ? Plug : Wrench);
  const label = toolLabel(call.name);
  const stateIcon =
    call.state === "running" ? (
      <Loader2 size={14} className="tools__spin" aria-label="Running" />
    ) : call.state === "done" ? (
      <CheckCircle2 size={14} className="tools__ok" aria-label="Done" />
    ) : call.state === "waiting" ? (
      <ShieldAlert size={14} className="tools__wait" aria-label="Waiting for your approval" />
    ) : (
      <XCircle size={14} className="tools__err" aria-label={call.state === "declined" ? "Declined" : "Failed"} />
    );

  return (
    <li className="tools__item" data-state={call.state}>
      <div className="tools__row">
        <Icon size={15} strokeWidth={1.6} aria-hidden className="tools__icon" />
        <span className="tools__label">{label}</span>
        <code className="tools__args" title={call.arguments}>
          {argumentSummary(call.arguments)}
        </code>
        {stateIcon}
        {call.result !== undefined && (
          <button type="button" className="tools__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Result"} <ChevronDown size={12} data-open={open || undefined} />
          </button>
        )}
      </div>
      {call.state === "waiting" && (
        <div className="tools__approval">
          {call.name === "send_email" && (
            <pre className="tools__result pv-selectable" aria-label="The email">
              {letter(call.arguments)}
            </pre>
          )}
          {call.summary && <p className="tools__summary">{call.summary}</p>}
          <p>
            {call.name.startsWith("browser_")
              ? "This happens on the website as you, if you are signed in there. What the page then shows goes to the model."
              : call.name === "use_computer"
              ? "The agent wants to use an app on this PC. Windows will ask you to allow it."
              : call.name === "send_email"
                ? "This is sent from your address as soon as you approve it. Check who it goes to and what it says."
                : "This reaches outside PexVeth. Approve only if you expect it: the page's content will be sent to the model."}
          </p>
          {decided === undefined ? (
            <div className="button-row">
              <Button size="sm" variant="primary" disabled={!onDecide} onClick={() => onDecide?.(true)}>
                {call.name === "send_email" ? "Send" : "Approve"}
              </Button>
              <Button size="sm" disabled={!onDecide} onClick={() => onDecide?.(false)}>
                Deny
              </Button>
            </div>
          ) : (
            <p className="muted">{decided ? "Approved" : "Denied"}; continuing once every request has a decision…</p>
          )}
        </div>
      )}
      {open && call.result !== undefined && <pre className="tools__result pv-selectable">{call.result}</pre>}
    </li>
  );
}
