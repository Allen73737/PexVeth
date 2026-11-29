import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ThemePreference, WorkspaceId } from "@pexveth/shared-types";

/**
 * UI layout preferences. Non-critical: persisted to localStorage and safe to lose.
 * Durable local settings belong in the runtime's SQLite store (see services/native.ts).
 */
interface LayoutState {
  activeWorkspace: WorkspaceId;
  theme: ThemePreference;
  paletteOpen: boolean;
  setActiveWorkspace: (id: WorkspaceId) => void;
  setTheme: (theme: ThemePreference) => void;
  setPaletteOpen: (open: boolean) => void;
}

export const useLayout = create<LayoutState>()(
  persist(
    (set) => ({
      activeWorkspace: "chat",
      theme: "dark",
      paletteOpen: false,
      setActiveWorkspace: (activeWorkspace) => set({ activeWorkspace, paletteOpen: false }),
      setTheme: (theme) => set({ theme }),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
    }),
    {
      name: "pexveth.layout",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Transient UI state is never restored.
      partialize: ({ activeWorkspace, theme }) => ({ activeWorkspace, theme }),
    },
  ),
);
