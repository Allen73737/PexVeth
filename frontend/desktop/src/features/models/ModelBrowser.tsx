import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, RefreshCw, Search, X } from "lucide-react";
import type { ModelSummary } from "@pexveth/api-contracts";
import { Button, Dialog, IconButton, Spinner } from "@pexveth/shared-ui";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { chatKeys, listModels } from "../chat/api";
import { costLabel } from "../chat/ModelPicker";
import { useChat } from "../chat/store";

export type CostKind = "Local" | "Free" | "Paid";
export type SortKey = "name" | "context" | "price";

export interface ModelFilter {
  query: string;
  costs: CostKind[];
  capability: string | null;
  sort: SortKey;
}

export const DEFAULT_FILTER: ModelFilter = { query: "", costs: [], capability: null, sort: "name" };

/** Price of a million input plus a million output tokens, for sorting; free and local cost 0. */
function priceKey(m: ModelSummary): number {
  if (m.locality === "local" || m.freeTier) return 0;
  return m.pricing ? m.pricing.inputPerMTok + m.pricing.outputPerMTok : Number.POSITIVE_INFINITY;
}

/** Filters and sorts models. Unknown context windows and prices sort last. */
export function filterModels(models: ModelSummary[], f: ModelFilter): ModelSummary[] {
  const words = f.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out = models.filter((m) => {
    if (f.costs.length && !f.costs.includes(costLabel(m))) return false;
    if (f.capability && !m.capabilities.includes(f.capability)) return false;
    const hay = `${m.displayName} ${m.providerModelId} ${m.providerName} ${m.ref}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const byName = (a: ModelSummary, b: ModelSummary) => a.displayName.localeCompare(b.displayName);
  return out.sort((a, b) => {
    if (f.sort === "context") return (b.contextWindow ?? -1) - (a.contextWindow ?? -1) || byName(a, b);
    if (f.sort === "price") return priceKey(a) - priceKey(b) || byName(a, b);
    return byName(a, b);
  });
}

export function capabilityList(models: ModelSummary[]): string[] {
  return [...new Set(models.flatMap((m) => m.capabilities))].sort();
}

const perM = (n: number) => (n === 0 ? "$0" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

export function priceText(m: ModelSummary): string {
  if (m.locality === "local") return "Runs on this PC";
  if (m.freeTier) return "Free";
  if (!m.pricing) return "Price not published";
  return `${perM(m.pricing.inputPerMTok)} in · ${perM(m.pricing.outputPerMTok)} out`;
}

export function contextText(n: number | null): string {
  if (!n) return "Unknown";
  return n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}K`;
}

export function ModelBrowser() {
  const open = useLayout((s) => s.modelBrowserOpen);
  const close = () => useLayout.getState().setModelBrowserOpen(false);
  return (
    <Dialog open={open} onClose={close} label="Model browser" size="wide">
      {open && <BrowserBody onClose={close} />}
    </Dialog>
  );
}

function BrowserBody({ onClose }: { onClose: () => void }) {
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const modelRef = useChat((s) => s.modelRef);
  const allowPaid = useChat((s) => s.allowPaid);
  const [filter, setFilter] = useState<ModelFilter>(DEFAULT_FILTER);
  const all = useMemo(() => models.data ?? [], [models.data]);
  const shown = useMemo(() => filterModels(all, filter), [all, filter]);
  const capabilities = useMemo(() => capabilityList(all), [all]);
  const counts = useMemo(() => {
    const c: Record<CostKind, number> = { Local: 0, Free: 0, Paid: 0 };
    for (const m of all) c[costLabel(m)]++;
    return c;
  }, [all]);

  const toggleCost = (k: CostKind) => setFilter((f) => ({ ...f, costs: f.costs.includes(k) ? f.costs.filter((x) => x !== k) : [...f.costs, k] }));

  const use = (m: ModelSummary) => {
    useChat.getState().setModel(m.ref);
    onClose();
    useLayout.getState().setActiveWorkspace("chat");
    notify({ tone: "success", title: `Chat will use ${m.displayName}` });
  };

  const copy = (m: ModelSummary) =>
    void navigator.clipboard
      ?.writeText(m.ref)
      .then(() => notify({ tone: "success", title: "Model id copied", description: `Use "${m.ref}" as the model in API requests.` }))
      .catch(() => notify({ tone: "error", title: "Could not copy", description: "Clipboard access was refused." }));

  return (
    <div className="models">
      <header className="models__head">
        <div>
          <h2 className="models__title">Models</h2>
          <p className="models__sub">
            {all.length} available · {counts.Local} local · {counts.Free} free · {counts.Paid} paid. Prices are the provider&apos;s published rates per million tokens.
          </p>
        </div>
        <IconButton label="Refresh models" onClick={() => void models.refetch()}>
          <RefreshCw size={15} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="Close model browser" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>

      <div className="models__filters">
        <div className="models__search" role="search">
          <Search size={14} strokeWidth={1.75} aria-hidden />
          <input
            className="input"
            type="search"
            autoFocus
            aria-label="Search models"
            placeholder="Search by name, provider or id"
            value={filter.query}
            onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          />
        </div>
        <div className="models__chips" role="group" aria-label="Cost">
          {(["Local", "Free", "Paid"] as const).map((k) => (
            <button key={k} type="button" className="models__chip" aria-pressed={filter.costs.includes(k)} onClick={() => toggleCost(k)}>
              {k}
            </button>
          ))}
        </div>
        <select
          className="input input--sm models__select"
          aria-label="Capability"
          value={filter.capability ?? ""}
          onChange={(e) => setFilter((f) => ({ ...f, capability: e.target.value || null }))}
        >
          <option value="">Any capability</option>
          {capabilities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select className="input input--sm models__select" aria-label="Sort by" value={filter.sort} onChange={(e) => setFilter((f) => ({ ...f, sort: e.target.value as SortKey }))}>
          <option value="name">Sort: name</option>
          <option value="context">Sort: largest context</option>
          <option value="price">Sort: lowest price</option>
        </select>
      </div>

      <div className="models__body">
        {models.isPending ? (
          <Spinner label="Loading models" />
        ) : models.isError ? (
          <div className="callout callout--error" role="alert">
            Could not load models: {models.error.message}
          </div>
        ) : all.length === 0 ? (
          <p className="muted">No models available. Start Ollama or LM Studio on this PC, or add a provider key in Settings → Providers.</p>
        ) : shown.length === 0 ? (
          <p className="muted">No models match these filters.</p>
        ) : (
          <table className="table models__table">
            <caption className="sr-only">
              {shown.length} of {all.length} models
            </caption>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Provider</th>
                <th scope="col">Context</th>
                <th scope="col">Price per 1M tokens</th>
                <th scope="col">Capabilities</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => {
                const kind = costLabel(m);
                const blocked = kind === "Paid" && !allowPaid;
                const current = m.ref === modelRef;
                return (
                  <tr key={m.ref} data-current={current || undefined}>
                    <th scope="row" className="models__name">
                      <span>{m.displayName}</span>
                      <code>{m.providerModelId}</code>
                    </th>
                    <td>
                      {m.providerName}
                      <span className={`cost cost--${kind.toLowerCase()}`}>{kind}</span>
                    </td>
                    <td>{contextText(m.contextWindow)}</td>
                    <td>{priceText(m)}</td>
                    <td>
                      {m.capabilities.length ? (
                        <ul className="chips" aria-label={`${m.displayName} capabilities`}>
                          {m.capabilities.map((c) => (
                            <li key={c} className="chip">
                              {c}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="table__actions">
                      <IconButton label={`Copy id for ${m.displayName}`} onClick={() => copy(m)}>
                        <Copy size={14} />
                      </IconButton>
                      {current ? (
                        <span className="models__current">
                          <Check size={13} aria-hidden /> In use
                        </span>
                      ) : (
                        <Button size="sm" disabled={blocked} title={blocked ? "Turn on “Allow paid models” in the model picker first" : undefined} onClick={() => use(m)}>
                          Use in Chat
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {!allowPaid && counts.Paid > 0 && (
        <p className="models__foot">Paid models can be browsed but not chosen until you turn on “Allow paid models”. PexVeth never switches to one on its own.</p>
      )}
    </div>
  );
}
