import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2, X } from "lucide-react";
import { AgentListResponseSchema, API_PATHS, type BrowserAction, ConnectionListResponseSchema, type WorkflowEdge, type WorkflowGraph, type WorkflowNode } from "@pexveth/api-contracts";
import { Button, IconButton } from "@pexveth/shared-ui";
import { sessionActions } from "../../stores/session";
import { chatKeys, listModels } from "../chat/api";
import { usePictureMakers } from "../chat/Picture";
import { WebsiteSteps } from "./WebsiteSteps";
import { CodeField } from "./CodeField";
import { isTriggerType, keyFor, kindOf, wayLabel, WAYS, type Branch } from "./catalog";

interface Props {
  node: WorkflowNode;
  graph: WorkflowGraph;
  onChange: (node: WorkflowNode) => void;
  onRemove: () => void;
  onConnect: (edge: WorkflowEdge) => void;
  onRemoveEdge: (edge: WorkflowEdge) => void;
  onClose: () => void;
}

/** Steps that come before this one, whose results its placeholders can use. */
function earlier(graph: WorkflowGraph, id: string): WorkflowNode[] {
  const out = new Set<string>();
  const visit = (to: string) => {
    for (const e of graph.edges.filter((x) => x.to === to)) {
      if (out.has(e.from)) continue;
      out.add(e.from);
      visit(e.from);
    }
  };
  visit(id);
  return graph.nodes.filter((n) => out.has(n.id));
}

const HINT: Partial<Record<WorkflowNode["type"], string>> = {
  "trigger.manual": "{{trigger.<field>}} holds what you type when you press Run.",
  "trigger.schedule": "{{trigger.firedAt}} is when it fired.",
  "trigger.webhook": "{{trigger.body}} is what was sent, {{trigger.query}} the address's ?parts.",
  "trigger.email": "{{trigger.from}}, {{trigger.subject}}, {{trigger.text}} and {{trigger.date}}.",
  ai: "Gives {{key.text}}, and {{key.json}} when JSON is on.",
  agent: "Gives {{key.text}}.",
  http: "Gives {{key.status}} and {{key.body}}.",
  condition: "Gives {{key.result}}: true or false.",
  set: "Gives {{key.<field>}} for each field.",
  each: "Inside, {{key.item}} is the item and {{key.index}} its place from 0. Afterwards, {{key.results}} has each item's last result.",
  code: "Gives {{key.result}}: what the code returns.",
  browser: "Gives {{key.<name>}} for each text it reads.",
  "email.list": "Gives {{key.messages}} and {{key.count}}.",
  "email.send": "Gives {{key.sent}}.",
  "chat.post": "Gives {{key.conversationId}}.",
};

/** Settings of one step, its name and key, and which steps follow it. */
export function StepPanel({ node, graph, onChange, onRemove, onConnect, onRemoveEdge, onClose }: Props) {
  const kind = kindOf(node.type);
  const cfg = node.config as Record<string, unknown>;
  const set = (patch: Record<string, unknown>) => onChange({ ...node, config: { ...cfg, ...patch } } as WorkflowNode);
  const before = earlier(graph, node.id);
  const out = graph.edges.filter((e) => e.from === node.id);
  const targets = graph.nodes.filter((n) => n.id !== node.id && !isTriggerType(n.type) && !before.some((b) => b.id === n.id));
  const id = (f: string) => `wf-${node.id}-${f}`;

  const text = (field: string, label: string, opts: { area?: boolean; placeholder?: string; hint?: string } = {}) => (
    <div className="field">
      <label className="field__label" htmlFor={id(field)}>
        {label}
      </label>
      {opts.area ? (
        <textarea id={id(field)} className="input wf-panel__area" spellCheck={false} value={String(cfg[field] ?? "")} placeholder={opts.placeholder} onChange={(e) => set({ [field]: e.target.value })} />
      ) : (
        <input id={id(field)} className="input" spellCheck={false} value={String(cfg[field] ?? "")} placeholder={opts.placeholder} onChange={(e) => set({ [field]: e.target.value })} />
      )}
      {opts.hint && <small className="field__hint">{opts.hint}</small>}
    </div>
  );

  return (
    <aside className="wf-panel" aria-label={`${node.name} settings`}>
      <header className="wf-panel__head">
        <kind.icon size={16} strokeWidth={1.7} aria-hidden />
        <span className="wf-panel__kind">{kind.label}</span>
        <IconButton label="Close step settings" onClick={onClose}>
          <X size={14} strokeWidth={1.6} />
        </IconButton>
      </header>

      <div className="field">
        <label className="field__label" htmlFor={id("name")}>
          Name
        </label>
        <input
          id={id("name")}
          className="input"
          value={node.name}
          onChange={(e) => {
            const name = e.target.value;
            const taken = new Set(graph.nodes.filter((n) => n.id !== node.id).map((n) => n.key));
            onChange({ ...node, name, key: isTriggerType(node.type) ? "trigger" : keyFor(name || kind.label, taken) } as WorkflowNode);
          }}
        />
        <small className="field__hint">
          Later steps use its result as <code className="pv-selectable">{`{{${node.key}.…}}`}</code>. {HINT[node.type]?.replace(/key/g, node.key)}
        </small>
      </div>

      <Config node={node} cfg={cfg} set={set} text={text} id={id} earlier={before.map((b) => (isTriggerType(b.type) ? "trigger" : b.key))} />

      {before.length > 0 && (
        <div className="wf-panel__vars">
          <span className="field__label">You can use</span>
          <ul>
            {before.map((b) => (
              <li key={b.id}>
                <code className="pv-selectable">{`{{${isTriggerType(b.type) ? "trigger" : b.key}}}`}</code> <span className="muted">{b.name}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="wf-panel__next">
        <span className="field__label">Then</span>
        {out.length === 0 && <p className="muted">Nothing yet. Drag from the dot on its right, or choose below.</p>}
        <ul>
          {out.map((e) => (
            <li key={`${e.to}-${e.branch ?? ""}`}>
              {e.branch ? <span className={`wf-branch wf-branch--${e.branch}`}>{wayLabel(e.branch)}</span> : null}
              {graph.nodes.find((n) => n.id === e.to)?.name}
              <IconButton label={`Disconnect ${graph.nodes.find((n) => n.id === e.to)?.name ?? ""}`} onClick={() => onRemoveEdge(e)}>
                <X size={13} strokeWidth={1.6} />
              </IconButton>
            </li>
          ))}
        </ul>
        {targets.length > 0 && (
          <div className="agent-change__row">
            <label className="sr-only" htmlFor={id("next")}>
              Add a next step
            </label>
            <select
              id={id("next")}
              className="input"
              value=""
              onChange={(e) => {
                const [to, branch] = e.target.value.split("|");
                if (to) onConnect({ from: node.id, to, ...(branch ? { branch: branch as Branch } : {}) });
              }}
            >
              <option value="">Add a next step…</option>
              {targets.flatMap((t) =>
                WAYS[node.type]
                  ? WAYS[node.type]!.map(([branch, label]) => (
                      <option key={`${t.id}|${branch}`} value={`${t.id}|${branch}`}>
                        {node.type === "condition" ? `If ${label.toLowerCase()}` : label}: {t.name}
                      </option>
                    ))
                  : [
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>,
                    ],
              )}
            </select>
          </div>
        )}
      </div>

      {!isTriggerType(node.type) && (
        <Button variant="ghost" icon={<Trash2 size={14} />} onClick={onRemove}>
          Remove step
        </Button>
      )}
    </aside>
  );
}

type TextField = (field: string, label: string, opts?: { area?: boolean; placeholder?: string; hint?: string }) => React.ReactNode;

function Config({ node, cfg, set, text, id, earlier }: { earlier: string[]; node: WorkflowNode; cfg: Record<string, unknown>; set: (p: Record<string, unknown>) => void; text: TextField; id: (f: string) => string }) {
  const needsAgents = node.type === "agent";
  const needsAccounts = node.type === "email.send" || node.type === "email.list" || node.type === "trigger.email";
  const agents = useQuery({ queryKey: ["agents"], queryFn: async () => AgentListResponseSchema.parse(await sessionActions.request(API_PATHS.agents)).agents, enabled: needsAgents });
  const accounts = useQuery({
    queryKey: ["connections"],
    queryFn: async () => ConnectionListResponseSchema.parse(await sessionActions.request(API_PATHS.connections)).connections.filter((c) => c.kind === "email"),
    enabled: needsAccounts,
  });
  const makers = usePictureMakers(node.type === "picture");
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, enabled: node.type === "ai", staleTime: 5 * 60_000 });

  const account = needsAccounts && (
    <div className="field">
      <label className="field__label" htmlFor={id("account")}>
        Email account
      </label>
      <select id={id("account")} className="input" value={String(cfg.account ?? "")} onChange={(e) => set({ account: e.target.value || undefined })}>
        <option value="">{accounts.data?.[0] ? `First account (${accounts.data[0].detail})` : "Connect one in Integrations"}</option>
        {(accounts.data ?? []).map((a) => (
          <option key={a.id} value={a.detail}>
            {a.detail}
          </option>
        ))}
      </select>
    </div>
  );

  switch (node.type) {
    case "trigger.manual":
    case "trigger.webhook":
      return null;
    case "trigger.schedule": {
      const mode = String(cfg.mode);
      return (
        <>
          <div className="segmented" role="radiogroup" aria-label="How often">
            {[
              ["daily", "Every day at"],
              ["interval", "Every few minutes"],
            ].map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={mode === v} className="segmented__option" onClick={() => set(v === "daily" ? { mode: "daily", time: "08:00", minutes: undefined } : { mode: "interval", minutes: 60, time: undefined })}>
                {l}
              </button>
            ))}
          </div>
          {mode === "daily" ? (
            <div className="field">
              <label className="field__label" htmlFor={id("time")}>
                Time on this PC
              </label>
              <input id={id("time")} type="time" className="input" value={String(cfg.time ?? "08:00")} onChange={(e) => set({ time: e.target.value })} />
            </div>
          ) : (
            <div className="field">
              <label className="field__label" htmlFor={id("minutes")}>
                Every (minutes, at least 5)
              </label>
              <input id={id("minutes")} type="number" min={5} className="input" value={Number(cfg.minutes ?? 60)} onChange={(e) => set({ minutes: Math.max(5, Number(e.target.value) || 5) })} />
            </div>
          )}
          <small className="field__hint">Runs while PexVeth is open, or in the background if Settings → Background is on.</small>
        </>
      );
    }
    case "trigger.email":
      return (
        <>
          {account}
          {text("from", "Only from (optional)", { placeholder: "part of a name or address" })}
          {text("subject", "Subject contains (optional)")}
          <small className="field__hint">Checks every 5 minutes. Mail already there when you turn it on doesn't start it.</small>
        </>
      );
    case "ai":
      return (
        <>
          {text("prompt", "Prompt", { area: true, placeholder: "Summarise {{trigger.text}} in three bullet points." })}
          {text("system", "Instructions (optional)", { area: true })}
          <div className="field">
            <label className="field__label" htmlFor={id("model")}>
              Model
            </label>
            <select id={id("model")} className="input" value={String(cfg.model ?? "auto")} onChange={(e) => set({ model: e.target.value })}>
              <option value="auto">Auto (free models only)</option>
              {(models.data ?? [])
                .filter((m) => m.locality === "local" || m.freeTier)
                .map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.displayName} · {m.providerName}
                  </option>
                ))}
            </select>
            <small className="field__hint">Workflows run unattended, so they use free and local models only.</small>
          </div>
          <label className="check">
            <input type="checkbox" checked={!!cfg.json} onChange={(e) => set({ json: e.target.checked })} /> Answer as JSON, so later steps can read its fields
          </label>
        </>
      );
    case "agent":
      return (
        <>
          <div className="field">
            <label className="field__label" htmlFor={id("agent")}>
              Agent
            </label>
            <select id={id("agent")} className="input" value={String(cfg.agentId ?? "")} onChange={(e) => set({ agentId: e.target.value })}>
              <option value="">Choose an agent…</option>
              {(agents.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <small className="field__hint">It answers as itself, from its memory, without tools.</small>
          </div>
          {text("prompt", "Ask", { area: true })}
        </>
      );
    case "browser":
      return <WebsiteSteps actions={(cfg.actions as BrowserAction[]) ?? []} onChange={(actions) => set({ actions })} />;
    case "http": {
      const headers = (cfg.headers as { name: string; value?: string; keep?: boolean }[]) ?? [];
      return (
        <>
          <div className="agent-change__row">
            <label className="sr-only" htmlFor={id("method")}>
              Method
            </label>
            <select id={id("method")} className="input wf-panel__method" value={String(cfg.method)} onChange={(e) => set({ method: e.target.value })}>
              {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <label className="sr-only" htmlFor={id("url")}>
              Address
            </label>
            <input id={id("url")} className="input" spellCheck={false} placeholder="https://api.example.com/items?q={{trigger.q}}" value={String(cfg.url ?? "")} onChange={(e) => set({ url: e.target.value })} />
          </div>
          <span className="field__label">Headers</span>
          {headers.map((h, i) => (
            <div key={i} className="agent-change__row">
              <input className="input" aria-label={`Header ${i + 1} name`} placeholder="Authorization" value={h.name} onChange={(e) => set({ headers: headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <input
                className="input"
                type="password"
                aria-label={`Header ${i + 1} value`}
                placeholder={h.keep ? "Saved: type to replace" : "Value"}
                value={h.value ?? ""}
                onChange={(e) => set({ headers: headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
              />
              <IconButton label={`Remove header ${i + 1}`} onClick={() => set({ headers: headers.filter((_, j) => j !== i) })}>
                <X size={13} strokeWidth={1.6} />
              </IconButton>
            </div>
          ))}
          <Button size="sm" icon={<Plus size={13} />} onClick={() => set({ headers: [...headers, { name: "", value: "" }] })}>
            Add header
          </Button>
          <small className="field__hint">Header values are encrypted when saved and never shown again.</small>
          {cfg.method !== "GET" && text("body", "Body", { area: true, placeholder: '{"name": "{{trigger.body.name}}"}' })}
        </>
      );
    }
    case "condition":
      return (
        <>
          {text("left", "Value", { placeholder: "{{summary.text}}" })}
          <div className="field">
            <label className="field__label" htmlFor={id("op")}>
              Check
            </label>
            <select id={id("op")} className="input" value={String(cfg.op)} onChange={(e) => set({ op: e.target.value })}>
              {[
                ["contains", "contains"],
                ["not_contains", "doesn't contain"],
                ["equals", "is"],
                ["not_equals", "isn't"],
                ["is_empty", "is empty"],
                ["not_empty", "isn't empty"],
                ["greater", "is more than"],
                ["less", "is less than"],
                ["matches", "matches the pattern"],
              ].map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          {cfg.op !== "is_empty" && cfg.op !== "not_empty" && text("right", "Compared with")}
        </>
      );
    case "set": {
      const fields = (cfg.fields as { key: string; value: string }[]) ?? [];
      return (
        <>
          {fields.map((f, i) => (
            <div key={i} className="agent-change__row">
              <input className="input wf-panel__method" aria-label={`Field ${i + 1} name`} value={f.key} onChange={(e) => set({ fields: fields.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
              <input className="input" aria-label={`Field ${i + 1} value`} spellCheck={false} value={f.value} onChange={(e) => set({ fields: fields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
              <IconButton label={`Remove field ${i + 1}`} onClick={() => set({ fields: fields.filter((_, j) => j !== i) })}>
                <X size={13} strokeWidth={1.6} />
              </IconButton>
            </div>
          ))}
          <Button size="sm" icon={<Plus size={13} />} onClick={() => set({ fields: [...fields, { key: `field${fields.length + 1}`, value: "" }] })}>
            Add field
          </Button>
          <label className="check">
            <input type="checkbox" checked={!!cfg.parseJson} onChange={(e) => set({ parseJson: e.target.checked })} /> Read values that look like JSON as data
          </label>
        </>
      );
    }
    case "each":
      return (
        <>
          {text("list", "List", { area: true, placeholder: "{{inbox.messages}}", hint: "A list from an earlier step, or one item per line." })}
          <div className="field">
            <label className="field__label" htmlFor={id("each-limit")}>
              Stop if there are more than
            </label>
            <input id={id("each-limit")} type="number" min={1} max={200} className="input" value={Number(cfg.limit ?? 50)} onChange={(e) => set({ limit: Math.min(200, Math.max(1, Number(e.target.value) || 1)) })} />
          </div>
          <label className="check">
            <input type="checkbox" checked={!!cfg.keepGoing} onChange={(e) => set({ keepGoing: e.target.checked })} /> Carry on with the next item if one fails
          </label>
        </>
      );
    case "code":
      return <CodeField code={String(cfg.code ?? "")} onChange={(code) => set({ code })} earlier={earlier} />;
    case "approval":
      return text("message", "What to ask", { area: true, placeholder: "Send this summary to the team?\n\n{{summary.text}}", hint: "The run pauses until you answer in its history." });
    case "wait":
      return (
        <div className="field">
          <label className="field__label" htmlFor={id("wait")}>
            Minutes (up to a day)
          </label>
          <input id={id("wait")} type="number" min={1} max={1440} className="input" value={Number(cfg.minutes ?? 10)} onChange={(e) => set({ minutes: Math.min(1440, Math.max(1, Number(e.target.value) || 1)) })} />
        </div>
      );
    case "email.list":
      return (
        <>
          {account}
          <label className="check">
            <input type="checkbox" checked={!!cfg.unread} onChange={(e) => set({ unread: e.target.checked })} /> Unread only
          </label>
          <div className="field">
            <label className="field__label" htmlFor={id("days")}>
              From the last (days)
            </label>
            <input id={id("days")} type="number" min={1} max={365} className="input" value={Number(cfg.days ?? 1)} onChange={(e) => set({ days: Math.min(365, Math.max(1, Number(e.target.value) || 1)) })} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor={id("limit")}>
              At most
            </label>
            <input id={id("limit")} type="number" min={1} max={30} className="input" value={Number(cfg.limit ?? 10)} onChange={(e) => set({ limit: Math.min(30, Math.max(1, Number(e.target.value) || 1)) })} />
          </div>
        </>
      );
    case "email.send": {
      const allowed = (cfg.sendWithoutAsking as string[]) ?? [];
      return (
        <>
          {account}
          {text("to", "To", { placeholder: "{{trigger.from}} or names@example.com, separated by commas" })}
          {text("subject", "Subject")}
          {text("body", "Message", { area: true })}
          <div className="field">
            <label className="field__label" htmlFor={id("allow")}>
              Send without asking to (optional)
            </label>
            <input
              id={id("allow")}
              className="input"
              spellCheck={false}
              placeholder="me@example.com"
              value={allowed.join(", ")}
              onChange={(e) =>
                set({
                  sendWithoutAsking: e.target.value
                    .split(/[,\s]+/)
                    .map((a) => a.trim())
                    .filter(Boolean),
                })
              }
            />
            <small className="field__hint">Otherwise the run pauses and shows you the whole letter before it is sent.</small>
          </div>
        </>
      );
    }
    case "picture":
      return (
        <>
          {text("prompt", "Describe the picture", { area: true, placeholder: "A calm watercolour of {{trigger.text}}" })}
          <div className="field">
            <label className="field__label" htmlFor={id("maker")}>
              Made by
            </label>
            <select id={id("maker")} className="input" value={String(cfg.maker ?? "")} onChange={(e) => set({ maker: e.target.value })}>
              <option value="">{makers.data?.length === 0 ? "Nothing can make pictures yet" : "Choose…"}</option>
              {(makers.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.provider}
                  {m.local ? "" : " (may cost money)"}
                </option>
              ))}
            </select>
            <small className="field__hint">Makers on this PC are free. The others use your own key each time this runs.</small>
          </div>
          {text("title", "Chat title")}
        </>
      );
    case "chat.post":
      return (
        <>
          {text("title", "Chat title")}
          {text("content", "Message", { area: true, placeholder: "{{summary.text}}" })}
        </>
      );
  }
}
