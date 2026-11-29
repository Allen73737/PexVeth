import { useEffect, useSyncExternalStore } from "react";
import type { ResolvedTheme } from "@pexveth/design-system/palette";
import { useLayout } from "../stores/layout";

const query = "(prefers-color-scheme: light)";

function subscribe(cb: () => void) {
  const mql = window.matchMedia(query);
  mql.addEventListener("change", cb);
  return () => mql.removeEventListener("change", cb);
}

/** Resolves the user's preference (including "system") and applies it to <html data-theme>. */
export function useApplyTheme(): ResolvedTheme {
  const preference = useLayout((s) => s.theme);
  const systemLight = useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
  const resolved: ResolvedTheme = preference === "system" ? (systemLight ? "light" : "dark") : preference;

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
  }, [resolved]);

  return resolved;
}
