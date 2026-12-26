import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { chatKeys, listModels } from "../chat/api";
import { costLabel } from "../chat/ModelPicker";
import { useCompletion } from "./completion";

/** A small panel above the bar that closes on Escape or a press elsewhere. */
export function usePopup() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", away);
    };
  }, [open]);
  return { open, setOpen, box };
}

/** The switch for inline suggestions, in Studio's bottom bar. */
export function CompletionMenu() {
  const { on, model, error, set } = useCompletion();
  const { open, setOpen, box } = usePopup();
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000, enabled: open });
  const chosen = models.data?.find((m) => m.ref === model);
  return (
    <div className="studio-complete" ref={box}>
      <button type="button" className={`studio-bar__item${on && error ? " studio-bar__item--warn" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Sparkles size={13} strokeWidth={1.6} aria-hidden /> Suggestions {on ? (error ? "not working" : "on") : "off"}
      </button>
      {open && (
        <div className="studio-complete__menu" role="group" aria-label="Suggestions while typing">
          <label className="check">
            <input type="checkbox" checked={on} onChange={(e) => set({ on: e.target.checked, error: null })} /> Suggest code while I type
          </label>
          <label className="field">
            <span className="field__label">Model</span>
            <select className="input" value={model} onChange={(e) => set({ model: e.target.value, error: null })}>
              <option value="pexveth-fast">Quickest free model</option>
              {model !== "pexveth-fast" && !chosen && <option value={model}>{model}</option>}
              {(models.data ?? []).map((m) => (
                <option key={m.ref} value={m.ref}>
                  {m.displayName} · {m.providerName} · {costLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <p className="field__hint">
            {chosen?.locality === "local"
              ? "Your code stays on this PC."
              : `Each time you pause, the code around the cursor and the start of up to three open files go to the model's provider${chosen && costLabel(chosen) === "Paid" ? ", and each request costs money" : ""}. For privacy, choose a model on this PC, such as qwen2.5-coder in Ollama.`}{" "}
            Files that hold keys, such as .env, are never sent.
          </p>
          <p className="field__hint">
            <kbd>Tab</kbd> takes a suggestion, <kbd>Ctrl</kbd>+<kbd>→</kbd> one word, <kbd>Esc</kbd> dismisses it.
          </p>
          {on && error && <p className="auth__error">{error}</p>}
        </div>
      )}
    </div>
  );
}
