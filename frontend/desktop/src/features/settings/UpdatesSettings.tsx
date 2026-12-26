import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button, Spinner } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { checkForUpdates, checkSigned, installUpdate, openReleasePage, RELEASES_PAGE, type UpdateCheck } from "../../services/updates";
import { notify } from "../../stores/notifications";
import { Markdown } from "../chat/Markdown";

/** About and updates: current version, and a manual check against published releases. */
export function UpdatesSettings() {
  const [state, setState] = useState<{ busy: boolean; result: UpdateCheck | null; error: string | null }>({ busy: false, result: null, error: null });
  /** The version this build can install itself. */
  const [ready, setReady] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  const check = async () => {
    setState({ busy: true, result: null, error: null });
    try {
      const result = await checkForUpdates(__APP_VERSION__);
      // Not every release has a signed update; then the download link is still there.
      const signed = result.status === "update" && isNative() ? await checkSigned().catch(() => null) : null;
      setReady(signed?.version ?? null);
      setState({ busy: false, result, error: null });
    } catch (err) {
      setState({ busy: false, result: null, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const install = async () => {
    setProgress(0);
    try {
      await installUpdate(setProgress);
    } catch (err) {
      notify({ tone: "error", title: "The update wasn't installed", description: err && typeof err === "object" && "message" in err ? String(err.message) : String(err) });
      setProgress(null);
    }
  };

  const open = (url: string) =>
    void openReleasePage(url).catch((err: unknown) =>
      notify({ tone: "error", title: "Could not open the release page", description: err instanceof Error ? err.message : String(err) }),
    );

  const r = state.result;
  return (
    <section>
      <h2 className="settings__title">Updates</h2>
      <div className="hub__panel updates">
        <dl className="kv">
          <dt>Installed version</dt>
          <dd>{__APP_VERSION__}</dd>
          <dt>Release channel</dt>
          <dd>GitHub releases</dd>
        </dl>
        <p className="muted updates__note">
          Checking contacts GitHub only when you press the button. Updating keeps your data.
        </p>
        <div className="button-row">
          <Button variant="primary" icon={<RefreshCw size={15} strokeWidth={1.75} />} disabled={state.busy} onClick={() => void check()}>
            {state.busy ? "Checking…" : "Check for updates"}
          </Button>
          <Button onClick={() => open(RELEASES_PAGE)}>All releases</Button>
        </div>
        {state.busy && <Spinner label="Checking for updates" />}
        {state.error && (
          <p className="callout callout--error" role="alert">
            Could not check: {state.error}
          </p>
        )}
        {r?.status === "none" && <p className="callout" role="status">No releases have been published yet. You have the latest build.</p>}
        {r?.status === "current" && (
          <p className="callout" role="status">
            You are up to date. The latest release is {r.latest.version}.
          </p>
        )}
        {r?.status === "update" && (
          <div className="updates__available" role="status">
            <h3 className="settings__subtitle">
              {r.latest.name} is available <span className="badge">new</span>
            </h3>
            <p className="muted">
              You have {r.current}.{r.latest.publishedAt ? ` Released ${new Date(r.latest.publishedAt).toLocaleDateString()}.` : ""}
            </p>
            {r.latest.notes && (
              <div className="updates__notes pv-selectable">
                <Markdown text={r.latest.notes} />
              </div>
            )}
            {ready && (
              <Button variant="primary" icon={<Download size={15} strokeWidth={1.75} />} disabled={progress !== null} onClick={() => void install()}>
                {progress === null ? `Install ${ready} and restart` : `Downloading… ${progress}%`}
              </Button>
            )}
            <Button variant={ready ? "secondary" : "primary"} onClick={() => open(r.latest.url)}>
              {ready ? "Open the release page" : `Download ${r.latest.version}`}
            </Button>
            <small className="field__hint">{ready ? "PexVeth checks the update's signature, closes, and opens again. Save your work first." : "Run the new installer over this one."}</small>
          </div>
        )}
      </div>
    </section>
  );
}
