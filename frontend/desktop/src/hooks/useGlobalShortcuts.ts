import { useEffect } from "react";
import { WORKSPACES } from "../navigation/workspaces";
import { useLayout } from "../stores/layout";

/**
 * App-wide shortcuts:
 *   Ctrl+K        command palette
 *   Ctrl+1..8     switch workspace
 *   Ctrl+,        settings
 */
export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const { setPaletteOpen, paletteOpen, setActiveWorkspace } = useLayout.getState();

      if (e.key.toLowerCase() === "k" && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen(!paletteOpen);
        return;
      }
      if (e.key === ",") {
        e.preventDefault();
        setActiveWorkspace("settings");
        return;
      }
      const n = Number(e.key);
      const ws = Number.isInteger(n) ? WORKSPACES.find((w) => w.index === n) : undefined;
      if (ws && !e.shiftKey) {
        e.preventDefault();
        setActiveWorkspace(ws.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
