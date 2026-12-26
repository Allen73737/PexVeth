import { useId, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { useChat } from "../chat/store";
import { ask } from "../studio/review";

const WRITE = `Write the body of a JavaScript function for one step of an automation. It gets one argument, data: an object holding earlier steps' results by key. It must return a value that can be JSON. There is no network, no files, no timers, no imports and no async; plain modern JavaScript only. Handle missing values without throwing. Answer with the code alone, in one code block, with no function wrapper.`;

/** The code of a "Run code" step, with a model to write it from a description. */
export function CodeField({ code, onChange, earlier }: { code: string; onChange: (code: string) => void; earlier: string[] }) {
  const id = useId();
  const [want, setWant] = useState("");
  const [busy, setBusy] = useState(false);
  const write = async () => {
    setBusy(true);
    try {
      const { modelRef: model, allowPaid } = useChat.getState();
      const answer = await ask(WRITE, `It should: ${want}\n\nKeys in data: ${earlier.join(", ") || "trigger"}\n\nThe code now:\n${code}`, { model, allowPaid, signal: AbortSignal.timeout(90_000) });
      const written = (/```(?:js|javascript)?\s*\n([\s\S]*?)```/.exec(answer)?.[1] ?? answer).trim();
      if (!written) throw new Error("The model gave no code.");
      onChange(written);
    } catch (err) {
      notify({ tone: "error", title: "Couldn't write the code", description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor={id}>
          JavaScript
        </label>
        <textarea id={id} className="input wf-panel__area wf-panel__code" spellCheck={false} value={code} onChange={(e) => onChange(e.target.value)} />
        <small className="field__hint">Use data.&lt;key&gt; for earlier results, and return the answer. It runs apart from your PC: no files, no web, 2 seconds at most.</small>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={`${id}-want`}>
          Or say what it should do
        </label>
        <input id={`${id}-want`} className="input" placeholder="Keep only the unread emails, newest first" value={want} onChange={(e) => setWant(e.target.value)} />
      </div>
      <Button size="sm" icon={<Sparkles size={13} />} disabled={!want.trim() || busy} onClick={() => void write()}>
        {busy ? "Writing…" : "Write the code"}
      </Button>
    </>
  );
}
