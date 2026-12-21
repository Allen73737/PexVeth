import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Library, RefreshCw, Search, Sparkles } from "lucide-react";
import { SMART_MODELS, type ModelSummary } from "@pexveth/api-contracts";
import { Spinner } from "@pexveth/shared-ui";
import { chatKeys, listModels } from "./api";
import { useLayout } from "../../stores/layout";
import { useChat } from "./store";

const SMART_PROFILES: { ref: string; name: string; hint: string }[] = [
  { ref: "auto", name: "Auto", hint: "Local models first, then free cloud" },
  { ref: "pexveth-fast", name: "Smart · Fast", hint: "Fastest low-latency free/local model" },
  { ref: "pexveth-smart", name: "Smart · Frontier", hint: "Largest reasoning & context model" },
  { ref: "pexveth-code", name: "Smart · Code", hint: "Coding-specialized model" },
  { ref: "pexveth-reasoning", name: "Smart · Reasoning", hint: "Thinking / step-by-step reasoning model" },
  { ref: "pexveth-vision", name: "Smart · Vision", hint: "Image-capable model" },
];

export function costLabel(m: Pick<ModelSummary, "locality" | "freeTier">): "Local" | "Free" | "Paid" {
  return m.locality === "local" ? "Local" : m.freeTier ? "Free" : "Paid";
}

export function ModelPicker() {
  const modelRef = useChat((s) => s.modelRef);
  const setModel = useChat((s) => s.setModel);
  const allowPaid = useChat((s) => s.allowPaid);
  const setAllowPaid = useChat((s) => s.setAllowPaid);
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selected = models.data?.find((m) => m.ref === modelRef);
  const smartSelected = SMART_PROFILES.find((p) => p.ref === modelRef);
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, ModelSummary[]>();
    for (const m of models.data ?? []) {
      if (q && !`${m.displayName} ${m.providerModelId} ${m.providerName}`.toLowerCase().includes(q)) continue;
      const list = map.get(m.providerName) ?? [];
      list.push(m);
      map.set(m.providerName, list);
    }
    return [...map.entries()];
  }, [filter, models.data]);

  const label = smartSelected ? smartSelected.name : (selected?.displayName ?? modelRef.split(":").slice(1).join(":"));

  return (
    <div className="model-picker" ref={root}>
      <button type="button" className="model-picker__trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {(modelRef === "auto" || (SMART_MODELS as readonly string[]).includes(modelRef)) && <Sparkles size={13} strokeWidth={1.75} />}
        <span className="model-picker__label">{label}</span>
        {selected && <span className={`cost cost--${costLabel(selected).toLowerCase()}`}>{costLabel(selected)}</span>}
        <ChevronDown size={13} strokeWidth={1.75} />
      </button>
      {open && (
        <div className="model-picker__panel" role="dialog" aria-label="Choose a model">
          <div className="model-picker__search">
            <Search size={13} strokeWidth={1.75} />
            <input autoFocus placeholder="Search models" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search models" />
            <button type="button" className="model-picker__refresh" aria-label="Refresh models" onClick={() => void models.refetch()}>
              <RefreshCw size={13} strokeWidth={1.75} />
            </button>
          </div>
          <ul className="model-picker__list" role="listbox" aria-label="Models">
            {SMART_PROFILES.filter((p) => !filter.trim() || `${p.name} ${p.hint} ${p.ref}`.toLowerCase().includes(filter.trim().toLowerCase())).map((p) => (
              <li key={p.ref} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={modelRef === p.ref}
                  className="model-picker__option"
                  onClick={() => {
                    setModel(p.ref);
                    setOpen(false);
                  }}
                >
                  <Sparkles size={14} strokeWidth={1.75} />
                  <span className="model-picker__name">
                    {p.name}
                    <small>
                      {p.hint}
                      {p.ref === "auto" && allowPaid ? ", then paid" : ""}
                    </small>
                  </span>
                  {modelRef === p.ref && <Check size={14} />}
                </button>
              </li>
            ))}
            {models.isPending && (
              <li className="model-picker__note">
                <Spinner label="Loading models" />
              </li>
            )}
            {models.isError && <li className="model-picker__note">Could not load models: {models.error.message}</li>}
            {models.data?.length === 0 && (
              <li className="model-picker__note">
                No models available. Start Ollama or LM Studio on this PC, or ask an administrator to configure a cloud provider.
              </li>
            )}
            {groups.map(([provider, list]) => (
              <li key={provider} role="presentation">
                <p className="model-picker__group">{provider}</p>
                <ul role="presentation">
                  {list.map((m) => {
                    const paidBlocked = costLabel(m) === "Paid" && !allowPaid;
                    return (
                      <li key={m.ref} role="presentation">
                      <button
                        type="button"
                        role="option"
                        aria-selected={modelRef === m.ref}
                        aria-disabled={paidBlocked || undefined}
                        className="model-picker__option"
                        title={paidBlocked ? "Turn on paid models below to use this model" : m.providerModelId}
                        onClick={() => {
                          if (paidBlocked) return;
                          setModel(m.ref);
                          setOpen(false);
                        }}
                      >
                        <span className="model-picker__name">
                          {m.displayName}
                          <small>
                            {m.contextWindow ? `${Math.round(m.contextWindow / 1000)}K context` : "Context unknown"}
                            {m.capabilities.includes("vision") ? " · vision" : ""}
                            {m.capabilities.includes("reasoning") ? " · reasoning" : ""}
                          </small>
                        </span>
                        {m.capabilities.includes("vision") && <span className="cost cost--vision">Vision</span>}
                        <span className={`cost cost--${costLabel(m).toLowerCase()}`}>{costLabel(m)}</span>
                        {modelRef === m.ref && <Check size={14} />}
                      </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="model-picker__browse"
            onClick={() => {
              setOpen(false);
              useLayout.getState().setModelBrowserOpen(true);
            }}
          >
            <Library size={13} strokeWidth={1.75} aria-hidden /> Browse and compare all models
          </button>
          <label className="model-picker__paid">
            <input type="checkbox" checked={allowPaid} onChange={(e) => setAllowPaid(e.target.checked)} />
            Allow paid models
            <small>Off by default. PexVeth never switches to a paid model on its own.</small>
          </label>
        </div>
      )}
    </div>
  );
}
