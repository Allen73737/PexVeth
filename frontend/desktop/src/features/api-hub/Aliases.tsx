import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, Plus, Route, Search, Trash2, X } from "lucide-react";
import {
  API_PATHS,
  MODEL_ALIAS_MAX_MODELS,
  MODEL_ALIAS_PREFIX,
  ModelAliasListResponseSchema,
  ModelAliasResponseSchema,
  type CreateModelAliasRequest,
  type ModelAlias,
} from "@pexveth/api-contracts";
import { Button, Dialog, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { chatKeys, listModels } from "../chat/api";
import { costLabel } from "../chat/ModelPicker";

const aliasKeys = { list: ["model-aliases"] as const };
const aliasPath = (id: string) => API_PATHS.modelAlias.replace(":aliasId", encodeURIComponent(id));

async function listAliases() {
  return ModelAliasListResponseSchema.parse(await sessionActions.request(API_PATHS.modelAliases)).aliases;
}
async function createAlias(input: CreateModelAliasRequest) {
  return ModelAliasResponseSchema.parse(await sessionActions.request(API_PATHS.modelAliases, { method: "POST", body: input })).alias;
}
async function deleteAlias(id: string) {
  await sessionActions.request<void>(aliasPath(id), { method: "DELETE", body: {} });
}

/** Model aliases: `pexveth/<name>` tries a chain of models in order, for API callers. */
export function AliasesPanel() {
  const queryClient = useQueryClient();
  const aliases = useQuery({ queryKey: aliasKeys.list, queryFn: listAliases });
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: deleteAlias,
    onSuccess: async () => {
      setConfirm(null);
      await queryClient.invalidateQueries({ queryKey: aliasKeys.list });
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete the alias", description: err.message }),
  });

  return (
    <section className="hub__panel" aria-labelledby="aliases-title">
      <div className="hub__panel-head">
        <div>
          <h2 id="aliases-title" className="settings__subtitle">
            Model aliases
          </h2>
          <p className="muted">
            Give a chain of models one name. Callers use <code>{MODEL_ALIAS_PREFIX}name</code>; PexVeth tries the models in order
            and skips any that are down or not allowed for the key.
          </p>
        </div>
        <Button variant="primary" icon={<Plus size={15} strokeWidth={2} />} onClick={() => setCreating(true)}>
          New alias
        </Button>
      </div>
      {aliases.isPending ? (
        <Spinner label="Loading aliases" />
      ) : aliases.isError ? (
        <p className="callout callout--error">{aliases.error.message}</p>
      ) : aliases.data.length === 0 ? (
        <p className="muted">No aliases yet. Example: “fast” = Groq Llama, then OpenRouter Llama, then a local model.</p>
      ) : (
        <ul className="aliases">
          {aliases.data.map((a) => (
            <li key={a.id} className="aliases__item">
              <Route size={16} strokeWidth={1.6} aria-hidden className="aliases__icon" />
              <div className="aliases__body">
                <code className="aliases__name">
                  {MODEL_ALIAS_PREFIX}
                  {a.name}
                </code>
                {a.description && <span className="muted">{a.description}</span>}
                <ol className="aliases__chain" aria-label={`Models in ${a.name}, in order`}>
                  {a.models.map((m) => (
                    <li key={m} className="chip">
                      {m}
                    </li>
                  ))}
                </ol>
              </div>
              <IconButton
                label={`Copy ${MODEL_ALIAS_PREFIX}${a.name}`}
                onClick={() => void navigator.clipboard?.writeText(`${MODEL_ALIAS_PREFIX}${a.name}`).then(() => notify({ tone: "success", title: "Copied" }))}
              >
                <Copy size={14} strokeWidth={1.6} />
              </IconButton>
              {confirm === a.id ? (
                <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(a.id)}>
                  Delete
                </Button>
              ) : (
                <IconButton label={`Delete ${a.name}`} onClick={() => setConfirm(a.id)}>
                  <Trash2 size={14} strokeWidth={1.6} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={creating} onClose={() => setCreating(false)} label="Create model alias">
        {creating && <AliasForm existing={aliases.data ?? []} onDone={() => setCreating(false)} />}
      </Dialog>
    </section>
  );
}

/** Move one item in a list. Exported for tests. */
export function move<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

function AliasForm({ existing, onDone }: { existing: ModelAlias[]; onDone: () => void }) {
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [chain, setChain] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const taken = existing.some((a) => a.name === name);
  const validName = /^[a-z0-9][a-z0-9._-]{0,39}$/.test(name) && name !== "auto";

  const save = useMutation({
    mutationFn: () => createAlias({ name, description, models: chain }),
    onSuccess: async (a) => {
      await queryClient.invalidateQueries({ queryKey: aliasKeys.list });
      notify({ tone: "success", title: `Created ${MODEL_ALIAS_PREFIX}${a.name}` });
      onDone();
    },
    onError: (err) => notify({ tone: "error", title: "Could not create the alias", description: err.message }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (validName && !taken && chain.length) save.mutate();
  };
  const available = (models.data ?? []).filter((m) => !chain.includes(m.ref) && `${m.displayName} ${m.ref}`.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 40);

  return (
    <form className="auth alias-form" onSubmit={submit}>
      <h2 className="auth__title">New model alias</h2>
      <p className="auth__subtitle">Models are tried top to bottom. Paid models are skipped for keys that don't allow paid use.</p>
      <div className="field">
        <label className="field__label" htmlFor="alias-name">
          Name
        </label>
        <div className="alias-form__name">
          <code>{MODEL_ALIAS_PREFIX}</code>
          <input id="alias-name" className="input" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="fast" />
        </div>
        {name && !validName && <p className="field__hint field__hint--warn">Use lower-case letters, digits, dots, dashes or underscores.</p>}
        {taken && <p className="field__hint field__hint--warn">You already have an alias with this name.</p>}
      </div>
      <div className="field">
        <label className="field__label" htmlFor="alias-desc">
          Description <span className="field__optional">optional</span>
        </label>
        <input id="alias-desc" className="input" maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="field">
        <span className="field__label">
          Models, in order ({chain.length}/{MODEL_ALIAS_MAX_MODELS})
        </span>
        {chain.length === 0 ? (
          <p className="muted">Add models from the list below.</p>
        ) : (
          <ol className="alias-form__chain">
            {chain.map((ref, i) => (
              <li key={ref}>
                <span className="alias-form__step">{i + 1}</span>
                <span className="alias-form__ref">{ref}</span>
                <IconButton label={`Move ${ref} up`} disabled={i === 0} onClick={() => setChain(move(chain, i, -1))}>
                  <ArrowUp size={13} />
                </IconButton>
                <IconButton label={`Move ${ref} down`} disabled={i === chain.length - 1} onClick={() => setChain(move(chain, i, 1))}>
                  <ArrowDown size={13} />
                </IconButton>
                <IconButton label={`Remove ${ref}`} onClick={() => setChain(chain.filter((r) => r !== ref))}>
                  <X size={13} />
                </IconButton>
              </li>
            ))}
          </ol>
        )}
        <div className="convos__search chooser__search" role="search">
          <Search size={14} strokeWidth={1.75} aria-hidden className="convos__search-icon" />
          <input className="input input--sm" placeholder="Find models to add" aria-label="Find models to add" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        {models.isPending ? (
          <Spinner label="Loading models" />
        ) : (
          <ul className="chooser__list">
            {available.map((m) => (
              <li key={m.ref}>
                <button type="button" className="chooser__item" disabled={chain.length >= MODEL_ALIAS_MAX_MODELS} onClick={() => setChain([...chain, m.ref])}>
                  <Plus size={12} aria-hidden />
                  <span className="chooser__name">{m.displayName}</span>
                  <span className={`cost cost--${costLabel(m).toLowerCase()}`}>{costLabel(m)}</span>
                </button>
              </li>
            ))}
            {available.length === 0 && <li className="muted chooser__item">No more models.</li>}
          </ul>
        )}
      </div>
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={!validName || taken || chain.length === 0 || save.isPending}>
          {save.isPending ? "Creating…" : "Create alias"}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
