import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX, Pencil, Plug, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import {
  API_PATHS,
  MCP_SERVER_NAME,
  McpServerListResponseSchema,
  McpServerResponseSchema,
  McpServerTestResponseSchema,
  type McpServer,
  type McpServerTestResponse,
} from "@pexveth/api-contracts";
import { Button, Dialog, EmptyState, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

export const mcpKeys = { list: ["mcp-servers"] as const };
const serverPath = (id: string) => API_PATHS.mcpServer.replace(":serverId", encodeURIComponent(id));

/** Mirrors the backend check so mistakes show before saving. */
const CMD_META = /[&|<>^%!"]/;

/** One argument per line; blank lines are dropped. */
export function parseArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export function launchProblem(name: string, command: string, args: string[]): string | null {
  if (!MCP_SERVER_NAME.test(name)) return "Name: use 1–24 lowercase letters, digits or dashes (it becomes part of each tool's name).";
  if (!command.trim()) return "Enter the program to run, for example npx.";
  if ([command, ...args].some((p) => CMD_META.test(p))) return 'The command and arguments can\'t contain & | < > ^ % ! or ". Put each argument on its own line instead of quoting.';
  return null;
}

/** Mirrors validateUrl in the engine. */
export function urlProblem(name: string, url: string): string | null {
  if (!MCP_SERVER_NAME.test(name)) return launchProblem(name, "x", []);
  if (!/^https:\/\/[^\s]+$/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(url)) return "Enter the server's full address, starting with https://";
  return null;
}

export function McpPanel() {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: mcpKeys.list,
    queryFn: async () => McpServerListResponseSchema.parse(await sessionActions.request(API_PATHS.mcpServers)),
  });
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [tests, setTests] = useState<Record<string, McpServerTestResponse | "running">>({});
  const [confirm, setConfirm] = useState<McpServer | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: mcpKeys.list });

  const test = async (s: McpServer) => {
    setTests((t) => ({ ...t, [s.id]: "running" }));
    try {
      const r = McpServerTestResponseSchema.parse(await sessionActions.request(API_PATHS.mcpServerTest.replace(":serverId", encodeURIComponent(s.id)), { method: "POST" }));
      setTests((t) => ({ ...t, [s.id]: r }));
    } catch (err) {
      setTests((t) => ({ ...t, [s.id]: { ok: false, tools: [], error: err instanceof Error ? err.message : String(err) } }));
    }
  };

  const toggle = useMutation({
    mutationFn: (s: McpServer) => sessionActions.request(serverPath(s.id), { method: "PATCH", body: { enabled: !s.enabled } }),
    onSuccess: () => void refresh(),
    onError: (err) => notify({ tone: "error", title: "Could not change the server", description: err.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => sessionActions.request<void>(serverPath(id), { method: "DELETE" }),
    onSuccess: () => {
      setConfirm(null);
      notify({ tone: "success", title: "MCP server removed", description: "It was stopped and its tools are no longer offered." });
      void refresh();
    },
    onError: (err) => notify({ tone: "error", title: "Could not remove the server", description: err.message }),
  });

  if (list.isPending) return <Spinner label="Loading MCP servers" />;
  if (list.isError)
    return (
      <div className="callout callout--error" role="alert">
        Could not load MCP servers: {list.error.message}
      </div>
    );
  const { servers, available } = list.data;

  return (
    <section className="mcp" aria-labelledby="mcp-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="mcp-title" className="panel__title">
            MCP servers
          </h2>
          <p className="panel__hint">
            Add tools from Model Context Protocol servers to Chat&apos;s agent mode. A server is either a program that runs on this PC with your Windows permissions, or a service
            online. Only add servers you trust. PexVeth asks before every call to one of their tools.
          </p>
        </div>
        {available && (
          <Button variant="primary" icon={<Plus size={14} strokeWidth={2} />} onClick={() => setEditing("new")}>
            Add server
          </Button>
        )}
      </div>

      {!available ? (
        <div className="callout" role="note">
          MCP servers run only in the PexVeth desktop app, where the engine is on your own PC. This engine is a shared server, so it won&apos;t start programs.
        </div>
      ) : servers.length === 0 ? (
        <EmptyState
          icon={<Plug size={28} strokeWidth={1.5} />}
          title="No MCP servers yet"
          actions={
            <Button variant="primary" icon={<Plus size={14} strokeWidth={2} />} onClick={() => setEditing("new")}>
              Add server
            </Button>
          }
        >
          For example, a filesystem server runs <code>npx</code> with the arguments <code>-y</code>, <code>@modelcontextprotocol/server-filesystem</code> and a folder path.
        </EmptyState>
      ) : (
        <ul className="mcp__list" aria-label="MCP servers">
          {servers.map((s) => {
            const t = tests[s.id];
            return (
              <li key={s.id} className="mcp__item" data-disabled={!s.enabled || undefined}>
                <div className="mcp__row">
                  <Plug size={16} strokeWidth={1.6} aria-hidden />
                  <div className="mcp__info">
                    <span className="mcp__name">{s.name}</span>
                    <code className="mcp__cmd pv-selectable">{[s.command, ...s.args].join(" ")}</code>
                  </div>
                  <label className="mcp__toggle">
                    <input type="checkbox" checked={s.enabled} disabled={toggle.isPending} onChange={() => toggle.mutate(s)} />
                    {s.enabled ? "On" : "Off"}
                  </label>
                  <Button size="sm" disabled={t === "running"} onClick={() => void test(s)}>
                    {t === "running" ? "Starting…" : "Test"}
                  </Button>
                  <IconButton label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label={`Remove ${s.name}`} onClick={() => setConfirm(s)}>
                    <Trash2 size={14} />
                  </IconButton>
                </div>
                {t && t !== "running" && (
                  <div className="mcp__test" role="status">
                    {t.ok ? (
                      <>
                        <p className="mcp__ok">
                          <CircleCheck size={14} aria-hidden /> Connected{t.serverName ? ` to ${t.serverName}` : ""}: {t.tools.length} tool{t.tools.length === 1 ? "" : "s"}
                        </p>
                        {t.tools.length > 0 && (
                          <ul className="chips" aria-label={`${s.name} tools`}>
                            {t.tools.map((tool) => (
                              <li key={tool.name} className="chip" title={tool.description}>
                                {tool.name}
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    ) : (
                      <p className="mcp__err">
                        <CircleX size={14} aria-hidden /> {t.error ?? "Could not connect."}
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {available && (
        <p className="panel__hint mcp__note">
          <ShieldAlert size={13} aria-hidden /> Servers start only when Chat needs their tools, get only the keys you save for them, and stop after 10 idle minutes. Saved keys are encrypted.
        </p>
      )}

      <Dialog open={editing !== null} onClose={() => setEditing(null)} label={editing === "new" ? "Add MCP server" : "Edit MCP server"}>
        {editing !== null && (
          <ServerForm
            key={editing === "new" ? "new" : editing.id}
            existing={editing === "new" ? null : editing}
            onDone={() => {
              setEditing(null);
              void refresh();
            }}
            onCancel={() => setEditing(null)}
          />
        )}
      </Dialog>
      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} label="Remove MCP server">
        {confirm && (
          <div className="auth">
            <h2 className="auth__title">Remove “{confirm.name}”?</h2>
            <p className="auth__subtitle">PexVeth stops the server and stops offering its tools. Nothing on your PC is uninstalled.</p>
            <div className="button-row">
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(confirm.id)}>
                Remove server
              </Button>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </section>
  );
}

function ServerForm({ existing, onDone, onCancel }: { existing: McpServer | null; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState(existing?.name ?? "");
  const [command, setCommand] = useState(existing?.command ?? "");
  const [args, setArgs] = useState(existing?.args.join("\n") ?? "");
  const [transport, setTransport] = useState(existing?.transport ?? "stdio");
  const online = transport === "http";
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<{ name: string; value: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const secrets = { ...Object.fromEntries(removed.map((k) => [k, null])), ...Object.fromEntries(added.filter((k) => k.name.trim() && k.value).map((k) => [k.name.trim(), k.value])) };
      const body = { command: command.trim(), ...(online ? {} : { args: parseArgs(args) }), ...(Object.keys(secrets).length ? { secrets } : {}) };
      return McpServerResponseSchema.parse(
        existing
          ? await sessionActions.request(serverPath(existing.id), { method: "PATCH", body })
          : await sessionActions.request(API_PATHS.mcpServers, { method: "POST", body: { name: name.trim(), ...(online ? { transport } : {}), ...body } }),
      ).server;
    },
    onSuccess: (s) => {
      notify({ tone: "success", title: existing ? `Saved ${s.name}` : `Added ${s.name}`, description: "Use Test to start it and see its tools." });
      onDone();
    },
    onError: (err) => setError(err.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const called = existing ? existing.name : name.trim();
    const problem = online ? urlProblem(called, command.trim()) : launchProblem(called, command, parseArgs(args));
    if (problem) return setError(problem);
    setError(null);
    save.mutate();
  };
  return (
    <form className="auth" onSubmit={submit}>
      <header className="auth__header">
        <h2 className="auth__title">{existing ? `Edit ${existing.name}` : "Add MCP server"}</h2>
        <IconButton label="Close" onClick={onCancel}>
          <X size={16} />
        </IconButton>
      </header>
      {!existing && (
        <div className="field">
          <label className="field__label" htmlFor="mcp-name">
            Name
          </label>
          <input id="mcp-name" className="input" autoFocus maxLength={24} placeholder="files" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
        </div>
      )}
      {!existing && (
        <div className="segmented" role="radiogroup" aria-label="Where it runs">
          {(["stdio", "http"] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={transport === t} aria-selected={transport === t} className="segmented__item" onClick={() => setTransport(t)}>
              {t === "stdio" ? "On this PC" : "Online"}
            </button>
          ))}
        </div>
      )}
      <div className="field">
        <label className="field__label" htmlFor="mcp-command">
          {online ? "Address" : "Program"}
        </label>
        <input id="mcp-command" className="input input--code" spellCheck={false} placeholder={online ? "https://example.com/mcp" : "npx"} value={command} onChange={(e) => setCommand(e.target.value)} />
      </div>
      <div className="field" hidden={online}>
        <label className="field__label" htmlFor="mcp-args">
          Arguments <span className="field__optional">one per line</span>
        </label>
        <textarea
          id="mcp-args"
          className="input input--area input--code"
          rows={4}
          spellCheck={false}
          placeholder={"-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\you\\Documents"}
          value={args}
          onChange={(e) => setArgs(e.target.value)}
        />
        <small className="field__hint">Runs without a shell, so no quotes, pipes or variables.</small>
      </div>
      <fieldset className="field">
        <legend className="field__label">
          Keys <span className="field__optional">{online ? "sent as headers" : "environment variables"}</span>
        </legend>
        {existing?.secretNames
          .filter((k) => !removed.includes(k))
          .map((k) => (
            <div key={k} className="mcp__key">
              <code>{k}</code>
              <span className="muted">saved</span>
              <IconButton label={`Remove key ${k}`} onClick={() => setRemoved([...removed, k])}>
                <X size={13} />
              </IconButton>
            </div>
          ))}
        {added.map((k, i) => {
          const change = (patch: Partial<typeof k>) => setAdded(added.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          return (
            <div key={i} className="mcp__key">
              <input className="input input--code" aria-label={`Key ${i + 1} name`} spellCheck={false} placeholder={online ? "Authorization" : "API_KEY"} value={k.name} onChange={(e) => change({ name: e.target.value })} />
              <input className="input" type="password" autoComplete="off" aria-label={`Key ${i + 1} value`} placeholder={online ? "Bearer …" : "Value"} value={k.value} onChange={(e) => change({ value: e.target.value })} />
              <IconButton label={`Discard key ${i + 1}`} onClick={() => setAdded(added.filter((_, j) => j !== i))}>
                <X size={13} />
              </IconButton>
            </div>
          );
        })}
        <Button type="button" size="sm" icon={<Plus size={13} />} onClick={() => setAdded([...added, { name: online && !added.length && !existing ? "Authorization" : "", value: "" }])}>
          Add a key
        </Button>
        <small className="field__hint">Encrypted on this PC and given only to this server. You can replace a saved key, but not read it back.</small>
      </fieldset>
      {error && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? "Saving…" : existing ? "Save" : "Add server"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
