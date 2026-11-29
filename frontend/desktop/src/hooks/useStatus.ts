import { useQuery } from "@tanstack/react-query";
import { fetchHealth } from "../services/backend";
import { getAppInfo, isNative } from "../services/native";

/** Polls backend health. Cheap request; 15 s keeps idle CPU/network negligible. */
export function useBackendHealth() {
  return useQuery({
    queryKey: ["backend", "health"],
    queryFn: ({ signal }) => fetchHealth(signal),
    refetchInterval: 15_000,
    retry: false,
  });
}

export function useAppInfo() {
  return useQuery({
    queryKey: ["native", "app-info"],
    queryFn: getAppInfo,
    enabled: isNative(),
    staleTime: Infinity,
    retry: false,
  });
}
