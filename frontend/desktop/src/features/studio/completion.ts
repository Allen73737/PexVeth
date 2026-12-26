import { create } from "zustand";
import { persist } from "zustand/middleware";
import { API_PATHS, COMPLETE_PREFIX_MAX, COMPLETE_SUFFIX_MAX, CompleteCodeResponseSchema } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { useStudio } from "./store";

interface CompletionState {
  /** Off until the user turns it on: it sends code to a model as they type. */
  on: boolean;
  model: string;
  /** What went wrong last, shown in the menu instead of as a notice on every pause. */
  error: string | null;
  set: (patch: Partial<Pick<CompletionState, "on" | "model" | "error">>) => void;
}
export const useCompletion = create<CompletionState>()(
  persist((set) => ({ on: false, model: "pexveth-fast", error: null, set }), { name: "pexveth.completion", partialize: ({ on, model }) => ({ on, model }) }),
);

/** Files that usually hold passwords or keys are never sent for completion. */
export const isSecretFile = (path: string) => /(^|[\\/])(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.\w+)?|secrets?(\.\w+)?)$|\.(pem|key|pfx|p12|kdbx|jks|keystore)$/i.test(path);

/** What comes next at the cursor of `path`, or "" when completion is off or has nothing. */
export async function completeCode(path: string, before: string, after: string, signal: AbortSignal): Promise<string> {
  const { on, model, set } = useCompletion.getState();
  if (!on || isSecretFile(path)) return "";
  const ext = path.slice(path.lastIndexOf("."));
  // The start of other open files of the same kind shows names and style.
  const context = useStudio
    .getState()
    .tabs.filter((t) => t.path !== path && t.path.endsWith(ext) && !t.binary && t.content && !isSecretFile(t.path))
    .slice(0, 3)
    .map((t) => ({ path: t.path, text: t.content.slice(0, 1_500) }));
  try {
    const res = await sessionActions.request(API_PATHS.completeCode, {
      method: "POST",
      // A model the user picked may cost money, and picking it is consent; the automatic choice is free.
      body: { path, prefix: before.slice(-COMPLETE_PREFIX_MAX), suffix: after.slice(0, COMPLETE_SUFFIX_MAX), context, model, allowPaid: model !== "pexveth-fast" },
      signal,
    });
    if (useCompletion.getState().error) set({ error: null });
    return CompleteCodeResponseSchema.parse(res).text;
  } catch (err) {
    if (!signal.aborted) set({ error: err instanceof Error ? err.message : String(err) });
    return "";
  }
}
