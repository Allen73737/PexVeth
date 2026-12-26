import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, MessageSquare } from "lucide-react";
import { API_PATHS, LocalModelsStateSchema } from "@pexveth/api-contracts";
import { Button, Dialog, Spinner } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { useLayout } from "../../stores/layout";
import { sessionActions, useSession } from "../../stores/session";
import { AuthForm } from "../account/AuthDialog";
import { chatKeys, listModels } from "../chat/api";
import { useChat } from "../chat/store";
import { ProviderKeys } from "../settings/ProviderKeys";
import { formatBytes } from "../settings/StorageSettings";

/** Three steps to a first answer: an account, a model, a chat. Shown once, to someone not signed in. */
export function Welcome() {
  const welcomed = useLayout((s) => s.welcomed);
  const status = useSession((s) => s.status);
  const [seen, setSeen] = useState(false);
  // Someone already signed in when the app starts has no need of it.
  useEffect(() => {
    if (welcomed || seen || status === "restoring") return;
    if (status === "signed_in") useLayout.setState({ welcomed: true });
    else setSeen(true);
  }, [welcomed, seen, status]);
  const open = !welcomed && seen;
  const close = () => {
    setSeen(false);
    useLayout.setState({ welcomed: true });
  };
  return (
    <Dialog open={open} onClose={close} label="Welcome to PexVeth">
      {open && (
        <div className="welcome">
          <ol className="welcome__steps" aria-label="Steps">
            <li aria-current={status !== "signed_in" ? "step" : undefined}>
              {status === "signed_in" && <Check size={13} aria-label="done" />} Account
            </li>
            <li aria-current={status === "signed_in" ? "step" : undefined}>Model and first chat</li>
          </ol>
          {status === "signed_in" ? <ModelStep onDone={close} /> : <AuthForm initialMode="register" onDone={() => useSession.getState().status !== "signed_in" && close()} />}
        </div>
      )}
    </Dialog>
  );
}

const LOCAL_KEY = ["local-models"];

function ModelStep({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels });
  const chat = models.data?.filter((m) => m.locality === "local" || m.freeTier) ?? [];
  const local = useQuery({
    queryKey: LOCAL_KEY,
    queryFn: async () => LocalModelsStateSchema.parse(await sessionActions.request(API_PATHS.localModels)),
    refetchInterval: (q) => (q.state.data?.pulls.some((p) => p.status !== "error" && p.status !== "done") ? 1_000 : false),
  });
  const installed = local.data?.installed.length ?? 0;
  // A finished download is a new model to chat with.
  useEffect(() => {
    if (installed) void queryClient.invalidateQueries({ queryKey: chatKeys.models });
  }, [installed, queryClient]);
  const pull = useMutation({
    mutationFn: (name: string) => sessionActions.request(API_PATHS.localModelPull, { method: "POST", body: { name } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: LOCAL_KEY }),
  });
  const best = local.data?.suggested.find((m) => m.fit !== "too_big" && m.kinds.includes("chat"));
  const progress = local.data?.pulls[0];

  if (models.isPending) return <Spinner label="Looking for models" />;
  if (chat.length > 0)
    return (
      <div className="welcome__step">
        <h2 className="auth__title">You're ready</h2>
        <p className="auth__subtitle">
          {chat.length} free model{chat.length === 1 ? " is" : "s are"} ready. PexVeth picks one for each message, and uses paid models only if you allow them.
        </p>
        <Button
          variant="primary"
          icon={<MessageSquare size={14} />}
          onClick={() => {
            useLayout.getState().setActiveWorkspace("chat");
            useChat.getState().setActive(null);
            onDone();
          }}
        >
          Start your first chat
        </Button>
      </div>
    );
  return (
    <div className="welcome__step">
      <h2 className="auth__title">Choose a model</h2>
      <p className="auth__subtitle">PexVeth needs at least one AI model to answer. Both ways here are free, and you can add more later.</p>
      {local.data?.available && (
        <section className="hub__panel">
          <h3 className="panel__title">On this PC</h3>
          <p className="muted">Private and works offline. Best with a graphics card or 16 GB of memory.</p>
          {!local.data.running ? (
            <>
              <p>
                It runs through Ollama, a free app. Get it from{" "}
                <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
                  ollama.com/download
                </a>
                , then check again.
              </p>
              <Button size="sm" onClick={() => void local.refetch()} disabled={local.isFetching}>
                Check again
              </Button>
            </>
          ) : progress && progress.status !== "error" ? (
            <p role="status">
              Downloading {progress.name}
              {progress.totalBytes ? `: ${Math.floor((progress.completedBytes / progress.totalBytes) * 100)}% of ${formatBytes(progress.totalBytes)}` : "…"}
            </p>
          ) : best ? (
            <Button size="sm" icon={<Download size={13} />} disabled={pull.isPending} onClick={() => pull.mutate(best.name)}>
              Download {best.label} ({formatBytes(best.downloadBytes)})
            </Button>
          ) : (
            <p className="muted">None of the suggested models fit this PC. Use the cloud instead.</p>
          )}
          {(progress?.error ?? pull.error?.message) && <p className="field__hint field__hint--warn">{progress?.error ?? pull.error?.message}</p>}
        </section>
      )}
      {isNative() ? (
        <ProviderKeys only={["groq", "openrouter"]} />
      ) : (
        <p className="muted">In the browser preview, add provider keys to the engine's environment, then check again.</p>
      )}
      <div className="button-row">
        <Button size="sm" onClick={() => void models.refetch()} disabled={models.isFetching}>
          Check for models
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Set this up later
        </Button>
      </div>
    </div>
  );
}
