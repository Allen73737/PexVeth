import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, Cpu, RefreshCw } from "lucide-react";
import { API_PATHS, ProviderListResponseSchema } from "@pexveth/api-contracts";
import { Button, Spinner, StatusDot } from "@pexveth/shared-ui";
import { isNative } from "../../services/native";
import { sessionActions, useSession } from "../../stores/session";
import { ProviderKeys } from "./ProviderKeys";

const providersKey = ["providers"] as const;

async function fetchProviders(refresh: boolean) {
  const url = refresh ? `${API_PATHS.providers}?refresh=true` : API_PATHS.providers;
  return ProviderListResponseSchema.parse(await sessionActions.request(url)).providers;
}

export function ProvidersSettings() {
  const status = useSession((s) => s.status);
  const queryClient = useQueryClient();
  const providers = useQuery({ queryKey: providersKey, queryFn: () => fetchProviders(false), enabled: status === "signed_in" });

  return (
    <section>
      <h2 className="settings__title">Providers</h2>
      <p className="settings__lede">
        {isNative()
          ? "Add a key for any cloud provider below. Local providers (Ollama, LM Studio) are found automatically when they are running on this PC."
          : "In the browser preview, provider keys come from the backend's environment (backend/.env). Local providers (Ollama, LM Studio) are found automatically when they are running."}
      </p>
      {status !== "signed_in" ? (
        <p className="muted">Sign in to see provider status.</p>
      ) : providers.isPending ? (
        <Spinner label="Checking providers" />
      ) : providers.isError ? (
        <div className="callout callout--error" role="alert">
          Could not load providers: {providers.error.message}
        </div>
      ) : (
        <>
          {providers.data.length === 0 ? (
            <p className="callout">
              No providers are available yet. Add a provider key below, or start Ollama or LM Studio on this PC.
            </p>
          ) : (
            <ul className="device-list">
              {providers.data.map((p) => (
                <li key={p.id} className="device-list__item">
                  {p.locality === "local" ? (
                    <Cpu size={18} strokeWidth={1.5} className="device-list__icon" aria-hidden />
                  ) : (
                    <Cloud size={18} strokeWidth={1.5} className="device-list__icon" aria-hidden />
                  )}
                  <div className="device-list__body">
                    <p className="device-list__name">
                      {p.displayName}
                      {p.circuit === "open" && <span className="badge badge--warn">Cooling down</span>}
                    </p>
                    <p className="device-list__meta">
                      {p.status === "ok"
                        ? `${p.modelCount} model${p.modelCount === 1 ? "" : "s"}${p.latencyMs != null ? ` · ${p.latencyMs} ms` : ""}`
                        : (p.message ?? "Unavailable")}
                    </p>
                  </div>
                  <StatusDot tone={p.status === "ok" ? "ok" : "error"} label={p.status === "ok" ? "Available" : "Unavailable"} />
                </li>
              ))}
            </ul>
          )}
          <div className="button-row">
            <Button
              icon={<RefreshCw size={14} strokeWidth={1.75} />}
              disabled={providers.isFetching}
              onClick={() =>
                void queryClient.fetchQuery({ queryKey: providersKey, queryFn: () => fetchProviders(true), staleTime: 0 })
              }
            >
              {providers.isFetching ? "Checking…" : "Check again"}
            </Button>
          </div>
        </>
      )}
      {isNative() && <ProviderKeys />}
    </section>
  );
}
