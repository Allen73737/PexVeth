import { useState } from "react";
import { ArrowDown, ArrowUp, Circle, Plus, Square, TextSelect, X } from "lucide-react";
import { BROWSER_MAX_ACTIONS, type BrowserAction } from "@pexveth/api-contracts";
import { Button, IconButton } from "@pexveth/shared-ui";
import { useBrowser } from "../integrations/browser";

const KINDS = { link: "link", button: "button", field: "field", choice: "list", check: "box", text: "text" } as const;
const on = (t: { kind: keyof typeof KINDS; name: string }) => `${KINDS[t.kind]} ${t.name ? `“${t.name}”` : "without a name"}`;

export function actionLabel(a: BrowserAction): string {
  if (a.do === "open") return `Open ${a.url}`;
  if (a.do === "click") return `Press the ${on(a.target)}`;
  if (a.do === "type") return `Type “${a.text}” into the ${on(a.target)}${a.enter ? " and press Enter" : ""}`;
  if (a.do === "choose") return `Choose “${a.option}” in the ${on(a.target)}`;
  return a.target ? `Read the text “${a.target.name}” as ${a.as}` : `Read the whole page as ${a.as}`;
}

/** The same without what the box below it holds. */
function rowLabel(a: BrowserAction): string {
  if (a.do === "open") return "Open";
  if (a.do === "type") return `Type into the ${on(a.target)}`;
  if (a.do === "choose") return `Choose in the ${on(a.target)}`;
  if (a.do === "read") return a.target ? `Read “${a.target.name}” as` : "Read the whole page as";
  return actionLabel(a);
}

/** A website step: the user does it once in the agents' browser, and can edit what was recorded (D-050). */
export function WebsiteSteps({ actions, onChange }: { actions: BrowserAction[]; onChange: (actions: BrowserAction[]) => void }) {
  const { status, open, pick, stop } = useBrowser();
  const first = actions[0]?.do === "open" ? actions[0].url : "";
  const [url, setUrl] = useState(first);
  const s = status.data;
  const recording = s?.recording ?? null;
  const set = (i: number, a: BrowserAction) => onChange(actions.map((x, j) => (j === i ? a : x)));
  const move = (i: number, by: number) => {
    const next = [...actions];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    onChange(next);
  };
  const readPage = () => {
    const names = new Set(actions.flatMap((a) => (a.do === "read" ? [a.as] : [])));
    let as = "page";
    for (let i = 2; names.has(as); i++) as = `page${i}`;
    onChange([...actions, { do: "read", as }]);
  };

  if (recording) {
    return (
      <div className="web-steps" role="group" aria-label="Recording">
        <p role="status">
          <Circle size={10} fill="currentColor" aria-hidden className="web-steps__live" /> Recording. Do it once in the browser window that opened.
        </p>
        <ol className="web-steps__list">
          {recording.map((a, i) => (
            <li key={i}>{actionLabel(a)}</li>
          ))}
        </ol>
        <div className="button-row">
          <Button size="sm" variant="primary" icon={<Square size={12} />} disabled={stop.isPending} onClick={() => stop.mutate(undefined, { onSuccess: (steps) => onChange(steps) })}>
            Stop and keep
          </Button>
          <Button size="sm" icon={<TextSelect size={13} />} disabled={pick.isPending} onClick={() => pick.mutate()}>
            Choose text to read
          </Button>
        </div>
        {pick.isSuccess && <small className="field__hint">Now click the text in the browser. Later steps can use it.</small>}
        <small className="field__hint">Passwords aren't recorded. Sign in as usual; the browser stays signed in for later runs.</small>
      </div>
    );
  }

  return (
    <div className="web-steps">
      <div className="agent-change__row">
        <input className="input" aria-label="Website to start on" placeholder="example.com" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button size="sm" icon={<Circle size={12} />} disabled={!url.trim() || open.isPending || !s?.available} onClick={() => open.mutate({ url: url.trim(), record: true })}>
          {open.isPending ? "Opening…" : actions.length ? "Record again" : "Record"}
        </Button>
      </div>
      {s && (!s.available || !s.browser) && <small className="field__hint">{s.available ? "Install Microsoft Edge or Google Chrome to use this." : "This works in the PexVeth desktop app only."}</small>}
      {actions.length === 0 ? (
        <p className="muted">Press Record and do the task once in the browser. PexVeth notes what you press and type, and you can change it here afterwards.</p>
      ) : (
        <ol className="web-steps__list" aria-label="What it does">
          {actions.map((a, i) => (
            <li key={i}>
              <div className="web-steps__row">
                <span>{rowLabel(a)}</span>
                <IconButton label={`Move ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={12} />
                </IconButton>
                <IconButton label={`Move ${i + 1} down`} disabled={i === actions.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={12} />
                </IconButton>
                <IconButton label={`Remove ${i + 1}`} onClick={() => onChange(actions.filter((_, j) => j !== i))}>
                  <X size={12} />
                </IconButton>
              </div>
              {a.do === "open" && <input className="input input--sm" aria-label={`Address ${i + 1}`} spellCheck={false} value={a.url} onChange={(e) => set(i, { ...a, url: e.target.value })} />}
              {a.do === "type" && (
                <>
                  <input className="input input--sm" aria-label={`Text ${i + 1}`} value={a.text} onChange={(e) => set(i, { ...a, text: e.target.value })} />
                  <label className="check">
                    <input type="checkbox" checked={a.enter} onChange={(e) => set(i, { ...a, enter: e.target.checked })} /> Then press Enter
                  </label>
                </>
              )}
              {a.do === "choose" && <input className="input input--sm" aria-label={`Option ${i + 1}`} value={a.option} onChange={(e) => set(i, { ...a, option: e.target.value })} />}
              {a.do === "read" && <input className="input input--sm" aria-label={`Name ${i + 1}`} spellCheck={false} value={a.as} onChange={(e) => set(i, { ...a, as: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} />}
            </li>
          ))}
        </ol>
      )}
      {actions.length > 0 && actions.length < BROWSER_MAX_ACTIONS && (
        <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={readPage}>
          Read the page at the end
        </Button>
      )}
      <small className="field__hint">
        {"Text and addresses can hold {{…}} from earlier steps. "}When the workflow runs it presses these buttons as you, without asking, and only on the sites it opens here. Put an “Ask me first” step before it if it buys, sends or deletes something.
      </small>
    </div>
  );
}
