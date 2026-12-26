import { useCallback, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, MessageSquareText, Plug } from "lucide-react";
import { API_PATHS, McpOffersResponseSchema, McpServerListResponseSchema, McpTextResponseSchema, type McpPrompt } from "@pexveth/api-contracts";
import { Button, Dialog, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { mcpKeys } from "../extensions/Mcp";

interface Props {
  disabled?: boolean;
  onText: (name: string, text: string) => void;
  onPrompt: (text: string) => void;
}

/** Brings a file, record or ready-made message from one of the user's MCP servers into the message. Hidden without servers. */
export function ServerPicker({ disabled, onText, onPrompt }: Props) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const servers = useQuery({
    queryKey: mcpKeys.list,
    queryFn: async () => McpServerListResponseSchema.parse(await sessionActions.request(API_PATHS.mcpServers)),
    staleTime: 60_000,
  });
  if (!servers.data?.available || !servers.data.servers.some((s) => s.enabled)) return null;
  return (
    <>
      <IconButton label="Add from an MCP server" className="composer__attach" disabled={disabled} onClick={() => setOpen(true)}>
        <Plug size={15} strokeWidth={1.75} />
      </IconButton>
      {open && <Offers onClose={close} onText={onText} onPrompt={onPrompt} />}
    </>
  );
}

function Offers({ onClose, onText, onPrompt }: Omit<Props, "disabled"> & { onClose: () => void }) {
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const [filling, setFilling] = useState<{ server: string; prompt: McpPrompt } | null>(null);
  const offers = useQuery({ queryKey: ["mcp-offers"], queryFn: async () => McpOffersResponseSchema.parse(await sessionActions.request(API_PATHS.mcpOffers)).servers, staleTime: 0 });

  const get = async (path: string, server: string, body: object, done: (text: string) => void) => {
    setBusy(true);
    try {
      const r = McpTextResponseSchema.parse(await sessionActions.request(path.replace(":serverId", encodeURIComponent(server)), { method: "POST", body }));
      if (r.shortened) notify({ tone: "warning", title: "Only the first part was added", description: "It is too long for one message." });
      done(r.text);
      onClose();
    } catch (err) {
      notify({ tone: "error", title: "Could not get it from the server", description: err instanceof Error ? err.message : String(err) });
      setBusy(false);
    }
  };
  const ask = (server: string, prompt: McpPrompt, args: Record<string, string> = {}) => void get(API_PATHS.mcpServerPrompt, server, { name: prompt.name, arguments: args }, onPrompt);

  if (filling) {
    const { server, prompt } = filling;
    const submit = (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const typed = [...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v).trim()] as const).filter(([, v]) => v);
      ask(server, prompt, Object.fromEntries(typed));
    };
    return (
      <Dialog open onClose={onClose} label={prompt.title}>
        <form onSubmit={submit} className="auth offers">
          <h2 className="auth__title">{prompt.title}</h2>
          {prompt.description && <p className="auth__subtitle">{prompt.description}</p>}
          {prompt.arguments.map((a, i) => (
            <label key={a.name} className="field">
              <span className="field__label">
                {a.name}
                {!a.required && <span className="muted"> (optional)</span>}
              </span>
              <input className="input" name={a.name} required={a.required} autoFocus={i === 0} autoComplete="off" />
              {a.description && <span className="field__hint">{a.description}</span>}
            </label>
          ))}
          <div className="button-row">
            <Button type="submit" variant="primary" disabled={busy}>
              Add to message
            </Button>
            <Button variant="ghost" onClick={() => setFilling(null)}>
              Back
            </Button>
          </div>
        </form>
      </Dialog>
    );
  }

  const wanted = find.trim().toLowerCase();
  const match = (...words: string[]) => !wanted || words.some((w) => w.toLowerCase().includes(wanted));
  return (
    <Dialog open onClose={onClose} label="Add from an MCP server">
      <div className="auth offers">
        <h2 className="auth__title">Add from an MCP server</h2>
        <p className="auth__subtitle">It goes into your message box. Nothing is sent to the assistant until you send the message.</p>
        {offers.isPending ? (
          <Spinner label="Asking your servers" />
        ) : offers.isError ? (
          <p className="auth__error">{offers.error.message}</p>
        ) : (
          <>
            <input className="input" type="search" aria-label="Find" placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} />
            {offers.data.map((s) => {
              const prompts = s.prompts.filter((p) => match(s.name, p.title, p.description));
              const resources = s.resources.filter((r) => match(s.name, r.name, r.description, r.uri));
              return (
                <section key={s.id} aria-label={s.name}>
                  <h3 className="skill-picker__title">{s.name}</h3>
                  {s.error ? (
                    <p className="auth__error">{s.error}</p>
                  ) : (
                    prompts.length + resources.length === 0 && <p className="muted">{wanted ? "Nothing found." : "This server has only tools. The assistant can use them when Tools is on."}</p>
                  )}
                  {prompts.map((p) => (
                    <button key={`p:${p.name}`} type="button" className="skill-picker__item" disabled={busy} onClick={() => (p.arguments.length ? setFilling({ server: s.id, prompt: p }) : ask(s.id, p))}>
                      <span className="skill-picker__name">
                        <MessageSquareText size={13} aria-hidden /> {p.title}
                      </span>
                      {p.description && <span className="skill-picker__desc">{p.description}</span>}
                    </button>
                  ))}
                  {resources.map((r) => (
                    <button key={`r:${r.uri}`} type="button" className="skill-picker__item" disabled={busy} title={r.uri} onClick={() => void get(API_PATHS.mcpServerResource, s.id, { uri: r.uri }, (text) => onText(r.name, text))}>
                      <span className="skill-picker__name">
                        <FileText size={13} aria-hidden /> {r.name}
                      </span>
                      {r.description && <span className="skill-picker__desc">{r.description}</span>}
                    </button>
                  ))}
                </section>
              );
            })}
          </>
        )}
      </div>
    </Dialog>
  );
}
