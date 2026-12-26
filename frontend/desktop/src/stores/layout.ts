import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ThemePreference, WorkspaceId } from "@pexveth/shared-types";

/**
 * UI layout preferences. Non-critical: persisted to localStorage and safe to lose.
 * Durable local settings belong in the runtime's SQLite store (see services/native.ts).
 */
export type SettingsSectionId = "account" | "memory" | "appearance" | "background" | "computer" | "providers" | "local-models" | "shortcuts" | "updates" | "sync" | "backup" | "storage" | "diagnostics";

interface LayoutState {
  activeWorkspace: WorkspaceId;
  /** Section to show when Settings opens. Transient. */
  settingsSection: SettingsSectionId;
  theme: ThemePreference;
  /** The first-run steps were finished or closed. */
  welcomed: boolean;
  paletteOpen: boolean;
  /** The model browser dialog. Transient. */
  modelBrowserOpen: boolean;
  setModelBrowserOpen: (open: boolean) => void;
  setActiveWorkspace: (id: WorkspaceId) => void;
  setTheme: (theme: ThemePreference) => void;
  setPaletteOpen: (open: boolean) => void;
  setSettingsSection: (section: SettingsSectionId) => void;
  openSettings: (section: SettingsSectionId) => void;
}

export const useLayout = create<LayoutState>()(
  persist(
    (set) => ({
      activeWorkspace: "chat",
      settingsSection: "appearance",
      theme: "dark",
      welcomed: false,
      paletteOpen: false,
      modelBrowserOpen: false,
      setModelBrowserOpen: (modelBrowserOpen) => set({ modelBrowserOpen, paletteOpen: false }),
      setActiveWorkspace: (activeWorkspace) => set({ activeWorkspace, paletteOpen: false }),
      setTheme: (theme) => set({ theme }),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
      setSettingsSection: (settingsSection) => set({ settingsSection }),
      openSettings: (settingsSection) => set({ activeWorkspace: "settings", settingsSection, paletteOpen: false }),
    }),
    {
      name: "pexveth.layout",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Transient UI state is never restored.
      partialize: ({ activeWorkspace, theme, welcomed }) => ({ activeWorkspace, theme, welcomed }),
    },
  ),
);
