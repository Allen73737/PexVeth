import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@pexveth/shared-ui";
import { getBackground, isNative, setBackground, type Background } from "../../services/native";
import { notify } from "../../stores/notifications";

const KEY = ["background"];

/** Whether agents keep working with the window closed. */
export function BackgroundSettings() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: getBackground, enabled: isNative() });
  const save = useMutation({
    mutationFn: setBackground,
    onSuccess: (saved) => queryClient.setQueryData(KEY, saved),
    onError: (err: unknown) => notify({ tone: "error", title: "Could not change that", description: err && typeof err === "object" && "message" in err ? String(err.message) : String(err) }),
  });
  const now = state.data;
  const change = (patch: Partial<Background>) => now && save.mutate({ ...now, ...patch });
  return (
    <section>
      <h2 className="settings__title">Background</h2>
      {!isNative() ? (
        <p className="muted">This is available in the PexVeth desktop app.</p>
      ) : !now ? (
        <Spinner label="Reading settings" />
      ) : (
        <div className="hub__panel">
          <label className="check">
            <input type="checkbox" checked={now.enabled} disabled={save.isPending} onChange={(e) => change({ enabled: e.target.checked })} />
            <span>
              Keep working when I close the window
              <small>Schedules, reminders and the agent on your desktop carry on. Open or quit PexVeth from its icon next to the clock.</small>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={now.startWithWindows} disabled={!now.enabled || save.isPending} onChange={(e) => change({ startWithWindows: e.target.checked })} />
            <span>
              Start with Windows
              <small>Starts quietly when you sign in, without opening the window.</small>
            </span>
          </label>
        </div>
      )}
    </section>
  );
}
