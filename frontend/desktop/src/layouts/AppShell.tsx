import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";
import type { WorkspaceId } from "@pexveth/shared-types";
import { Spinner } from "@pexveth/shared-ui";
import { CommandPalette } from "../components/CommandPalette";
import { ModelBrowser } from "../features/models/ModelBrowser";
import { AgentDuties } from "../features/agents/AgentDuties";
import { ControlBanner } from "../features/agents/ControlBanner";
import { NavRail } from "../components/NavRail";
import { StatusBar } from "../components/StatusBar";
import { Toaster } from "../components/Toaster";
import { TitleBar } from "../components/TitleBar";
import { useGlobalShortcuts } from "../hooks/useGlobalShortcuts";
import { useDeviceSync } from "../hooks/useDeviceSync";
import { useApplyTheme } from "../hooks/useTheme";
import { Welcome } from "../features/welcome";
import { useLayout } from "../stores/layout";
import { ErrorBoundary } from "../app/ErrorBoundary";
import { getWorkspace } from "../navigation/workspaces";

// Each workspace is its own chunk, so startup only pays for the one in view.
const WORKSPACE_VIEWS: Record<WorkspaceId, LazyExoticComponent<ComponentType>> = {
  chat: lazy(() => import("../features/chat")),
  studio: lazy(() => import("../features/studio")),
  api: lazy(() => import("../features/api-hub")),
  projects: lazy(() => import("../features/projects")),
  agents: lazy(() => import("../features/agents")),
  workflows: lazy(() => import("../features/workflows")),
  knowledge: lazy(() => import("../features/knowledge")),
  extensions: lazy(() => import("../features/extensions")),
  integrations: lazy(() => import("../features/integrations")),
  settings: lazy(() => import("../features/settings")),
};

export function AppShell() {
  const resolvedTheme = useApplyTheme();
  useGlobalShortcuts();
  useDeviceSync();
  const active = useLayout((s) => s.activeWorkspace);
  const View = WORKSPACE_VIEWS[active] ?? WORKSPACE_VIEWS.chat;

  return (
    <div className="shell">
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>
      <TitleBar />
      <div className="shell__body">
        <NavRail />
        <main className="shell__main" id="workspace" tabIndex={-1} aria-label={`${getWorkspace(active).label} workspace`}>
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
      <p className="sr-only" role="status" aria-live="polite">
        {getWorkspace(active).label}
      </p>
      <StatusBar resolvedTheme={resolvedTheme} />
      <CommandPalette />
      <ModelBrowser />
      <ControlBanner />
      <AgentDuties />
      <Welcome />
      <Toaster />
    </div>
  );
}
