import { Moon, Sun } from "lucide-react";
import { StatusDot } from "@pexveth/shared-ui";
import { BACKEND_URL } from "../services/backend";
import { isNative } from "../services/native";
import { useAppInfo, useBackendHealth } from "../hooks/useStatus";
import { useLayout } from "../stores/layout";
import { useRecorder } from "../features/knowledge/recorder";
import type { ResolvedTheme } from "@pexveth/design-system/palette";

export function StatusBar({ resolvedTheme }: { resolvedTheme: ResolvedTheme }) {
  const health = useBackendHealth();
  const appInfo = useAppInfo();
  const setTheme = useLayout((s) => s.setTheme);

  const recording = useRecorder((s) => s.phase === "recording" || s.phase === "finishing");

  const backend = health.isPending
    ? ({ tone: "neutral", text: "Backend: connecting…" } as const)
    : health.isError
      ? ({ tone: "error", text: "Backend: offline" } as const)
      : health.data.status === "ok"
        ? ({ tone: "ok", text: `Backend ${health.data.version}` } as const)
        : ({ tone: "warning", text: "Backend: degraded (database)" } as const);

  const runtime = !isNative()
    ? "Browser preview: native features unavailable"
    : appInfo.data
      ? `Runtime ${appInfo.data.version} · local DB v${appInfo.data.localDbSchemaVersion}`
      : appInfo.isError
        ? "Runtime error"
        : "Runtime…";

  return (
    <footer className="statusbar">
      <span className="statusbar__item" title={health.isError ? `${BACKEND_URL}: ${String(health.error.message)}` : BACKEND_URL}>
        <StatusDot tone={backend.tone} label={backend.text} />
        {backend.text}
      </span>
      <span className="statusbar__item">{runtime}</span>
      <span className="statusbar__spacer" />
      {recording && (
        <button type="button" className="statusbar__button" onClick={() => useLayout.getState().setActiveWorkspace("knowledge")}>
          <span className="meeting-dot meeting-dot--on" aria-hidden /> Recording a meeting
        </button>
      )}
      <button
        type="button"
        className="statusbar__button"
        aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`}
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      >
        {resolvedTheme === "dark" ? <Sun size={12} /> : <Moon size={12} />}
      </button>
    </footer>
  );
}
