import { useState, type FormEvent } from "react";
import { AppWindow, Trash2 } from "lucide-react";
import { Button } from "@pexveth/shared-ui";
import { useBrowser } from "./browser";

/** The browser window agents use, where the user signs in to what agents may reach (D-049). */
export function AgentBrowser() {
  const { status, open, close } = useBrowser();
  const [url, setUrl] = useState("");
  const [forget, setForget] = useState(false);
  const s = status.data;
  if (!s) return null;
  const busy = open.isPending || close.isPending;
  const go = (e: FormEvent) => {
    e.preventDefault();
    open.mutate({ url: url.trim() });
  };
  return (
    <section className="hub__panel" aria-labelledby="browser-title">
      <h2 id="browser-title" className="panel__title">
        Agents' browser
      </h2>
      <p className="panel__hint">
        A separate {s.browser && s.browser !== "Your chosen browser" ? s.browser : "browser"} window that agents with the Browser tool, and workflows, can use. It has none of your own browser's sign-ins. To let them use an account, open it here and sign in yourself once.
        Agents ask you before each new site and before each button; they can't fill in passwords or card details, and downloads are off.
      </p>
      {!s.available ? (
        <p className="muted">This works in the PexVeth desktop app only.</p>
      ) : !s.browser ? (
        <p className="muted">Install Microsoft Edge or Google Chrome to use it.</p>
      ) : (
        <>
          <form className="agent-change__row" onSubmit={go}>
            <input className="input" aria-label="Address to open" placeholder="example.com" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button type="submit" icon={<AppWindow size={14} />} disabled={busy}>
              {open.isPending ? "Opening…" : s.running && !url.trim() ? "Show" : "Open"}
            </Button>
            {s.running && (
              <Button variant="ghost" disabled={busy} onClick={() => close.mutate(false)}>
                Close
              </Button>
            )}
          </form>
          {s.sites.length > 0 && <p className="muted">Until it closes, agents may use: {s.sites.join(", ")}</p>}
          <div className="button-row">
            {forget ? (
              <Button size="sm" variant="danger" disabled={busy} onClick={() => close.mutate(true, { onSettled: () => setForget(false) })}>
                {close.isPending ? "Forgetting…" : "Sign out everywhere and forget"}
              </Button>
            ) : (
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setForget(true)}>
                Forget its sign-ins and history
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
