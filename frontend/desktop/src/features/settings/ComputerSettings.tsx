import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button, Spinner } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { stopComputer, useDesktop } from "../agents/desktop";
import { useLimits } from "../agents/limits";

/** What agents may do on this PC (D-041). The fixed rules are in Rust; these can only make them stricter. */
export function ComputerSettings() {
  const { askEveryStep, only } = useLimits();
  const controlling = useDesktop((s) => s.controlling);
  const apps = useQuery({ queryKey: ["computer", "apps"], queryFn: () => invoke<{ exe: string; title: string }[]>("computer_apps"), enabled: isNative() && only !== null, staleTime: 0 });
  const names = [...new Set([...(only ?? []), ...(apps.data ?? []).map((a) => a.exe)])].sort();
  const toggle = (exe: string) => useLimits.setState((s) => ({ only: s.only?.includes(exe) ? s.only.filter((x) => x !== exe) : [...(s.only ?? []), exe] }));
  return (
    <section>
      <h2 className="settings__title">Agents on this PC</h2>
      {!isNative() ? (
        <p className="muted">This is available in the PexVeth desktop app.</p>
      ) : (
        <>
          <p className="settings__lede">
            An agent can use other apps only after you say yes, for 10 minutes at most. It always asks before sending, paying, deleting or signing in, in many languages, and before pressing a button it
            can't read. It can never use password fields, terminals, code editors, password managers or Windows settings.
          </p>
          <div className="hub__panel">
            <label className="check">
              <input type="checkbox" checked={askEveryStep} onChange={(e) => useLimits.setState({ askEveryStep: e.target.checked })} />
              <span>
                Ask before every step
                <small>Every click, key and piece of text waits for your yes.</small>
              </span>
            </label>
            <label className="check">
              <input type="checkbox" checked={only !== null} onChange={(e) => useLimits.setState({ only: e.target.checked ? [] : null })} />
              <span>
                Only in apps I choose
                <small>Agents can't see or use any other app. Opening another one asks you first.</small>
              </span>
            </label>
            {only !== null && (
              <fieldset className="field">
                <legend className="field__label">Apps agents may use</legend>
                {names.map((exe) => (
                  <label key={exe} className="check">
                    <input type="checkbox" checked={only.includes(exe)} onChange={() => toggle(exe)} />
                    <span>
                      {exe}
                      <small>{apps.data?.find((a) => a.exe === exe)?.title ?? "Not open now"}</small>
                    </span>
                  </label>
                ))}
                {apps.isFetching ? (
                  <Spinner label="Looking for open apps" />
                ) : (
                  <Button size="sm" icon={<RefreshCw size={13} />} onClick={() => void apps.refetch()}>
                    Look again
                  </Button>
                )}
                <small className="field__hint">Open an app to add it to this list.</small>
              </fieldset>
            )}
          </div>
          <p className="muted">Changes apply the next time you let an agent use the PC.</p>
          {controlling && (
            <Button size="sm" variant="danger" onClick={() => void stopComputer()}>
              Stop {controlling.name} now
            </Button>
          )}
        </>
      )}
    </section>
  );
}
