import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";
import type { WorkspaceId } from "@pexveth/shared-types";
import { Spinner } from "@pexveth/shared-ui";
import { CommandPalette } from "../components/CommandPalette";
import { ModelBrowser } from "../features/models/ModelBrowser";
import { NavRail } from "../components/NavRail";
import { StatusBar } from "../components/StatusBar";
import { Toaster } from "../components/Toaster";
import { TitleBar } from "../components/TitleBar";
import { useGlobalShortcuts } from "../hooks/useGlobalShortcuts";
import { useApplyTheme } from "../hooks/useTheme";
import { useLayout } from "../stores/layout";
import { ErrorBoundary } from "../app/ErrorBoundary";

// Each workspace is its own chunk, so startup only pays for the one in view.
const WORKSPACE_VIEWS: Record<WorkspaceId, LazyExoticComponent<ComponentType>> = {
  chat: lazy(() => import("../features/chat")),
  studio: lazy(() => import("../features/studio")),
  api: lazy(() => import("../features/api-hub")),
  projects: lazy(() => import("../features/projects")),
  agents: lazy(() => import("../features/agents")),
  extensions: lazy(() => import("../features/extensions")),
  integrations: lazy(() => import("../features/integrations")),
  settings: lazy(() => import("../features/settings")),
};

export function AppShell() {
  const resolvedTheme = useApplyTheme();
  useGlobalShortcuts();
  const active = useLayout((s) => s.activeWorkspace);
  const View = WORKSPACE_VIEWS[active] ?? WORKSPACE_VIEWS.chat;

  return (
    <div className="shell">
      <TitleBar />
      <div className="shell__body">
        <NavRail />
        <main className="shell__main" aria-label="Workspace">
          {/* key resets the boundary when switching workspaces */}
          <ErrorBoundary key={active}>
            <Suspense
              fallback={
                <div className="shell__loading">
                  <Spinner />
                </div>
              }
            >
              <View />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <StatusBar resolvedTheme={resolvedTheme} />
      <CommandPalette />
      <ModelBrowser />
      <Toaster />
    </div>
  );
}
