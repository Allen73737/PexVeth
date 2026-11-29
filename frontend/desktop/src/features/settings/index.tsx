import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import type { ThemePreference } from "@pexveth/shared-types";
import { Spinner, StatusDot } from "@pexveth/shared-ui";
import { BACKEND_URL } from "../../services/backend";
import { isNative } from "../../services/native";
import { useAppInfo, useBackendHealth } from "../../hooks/useStatus";
import { useLayout } from "../../stores/layout";

type SectionId = "appearance" | "diagnostics";

/** Sections that work today, followed by the planned ones (shown disabled with their milestone). */
const AVAILABLE: { id: SectionId; label: string }[] = [
  { id: "appearance", label: "Appearance" },
  { id: "diagnostics", label: "Diagnostics" },
];

const PLANNED: { label: string; milestone: number }[] = [
  { label: "Account", milestone: 1 },
  { label: "Keyboard shortcuts", milestone: 1 },
  { label: "Notifications", milestone: 1 },
  { label: "Updates", milestone: 1 },
  { label: "Providers", milestone: 2 },
  { label: "Models", milestone: 2 },
  { label: "Routing & fallbacks", milestone: 2 },
  { label: "Chat", milestone: 3 },
  { label: "API keys", milestone: 4 },
  { label: "Studio", milestone: 5 },
  { label: "Terminal", milestone: 5 },
  { label: "Git", milestone: 5 },
  { label: "Agents", milestone: 6 },
  { label: "MCP", milestone: 6 },
  { label: "Extensions", milestone: 6 },
  { label: "Integrations", milestone: 7 },
  { label: "Memory", milestone: 7 },
  { label: "Storage", milestone: 7 },
  { label: "Privacy & security", milestone: 8 },
  { label: "Performance", milestone: 8 },
];

export default function SettingsWorkspace() {
  const [section, setSection] = useState<SectionId>("appearance");
  return (
    <div className="settings">
      <nav className="settings__nav" aria-label="Settings sections">
        <h1 className="settings__heading">Settings</h1>
        <ul>
          {AVAILABLE.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className="settings__link"
                aria-current={section === s.id ? "page" : undefined}
                onClick={() => setSection(s.id)}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
        <h2 className="settings__subheading">Planned</h2>
        <ul>
          {PLANNED.map((s) => (
            <li key={s.label} className="settings__planned" aria-disabled="true">
              {s.label}
              <span>M{s.milestone}</span>
            </li>
          ))}
        </ul>
      </nav>
      <div className="settings__content">
        {section === "appearance" && <AppearanceSettings />}
        {section === "diagnostics" && <DiagnosticsSettings />}
      </div>
    </div>
  );
}

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: "dark", label: "Dark", icon: Moon },
  { value: "light", label: "Light", icon: Sun },
  { value: "system", label: "Match system", icon: Monitor },
];

function AppearanceSettings() {
  const theme = useLayout((s) => s.theme);
  const setTheme = useLayout((s) => s.setTheme);
  return (
    <section>
      <h2 className="settings__title">Appearance</h2>
      <fieldset className="field">
        <legend className="field__label">Theme</legend>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {THEMES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={theme === value}
              className="segmented__option"
              onClick={() => setTheme(value)}
            >
              <Icon size={14} strokeWidth={1.6} />
              {label}
            </button>
          ))}
        </div>
      </fieldset>
    </section>
  );
}

function DiagnosticsSettings() {
  const health = useBackendHealth();
  const appInfo = useAppInfo();
  return (
    <section>
      <h2 className="settings__title">Diagnostics</h2>
      <dl className="kv pv-selectable">
        <dt>Backend URL</dt>
        <dd>
          <code>{BACKEND_URL}</code>
        </dd>
        <dt>Backend</dt>
        <dd>
          {health.isPending ? (
            <Spinner label="Checking backend" />
          ) : health.isError ? (
            <span className="kv__inline">
              <StatusDot tone="error" label="offline" /> Unreachable: {health.error.message}. Start it with <code>pnpm dev:backend</code>.
            </span>
          ) : (
            <span className="kv__inline">
              <StatusDot tone={health.data.status === "ok" ? "ok" : "warning"} label={health.data.status} />
              {health.data.status} · v{health.data.version} · up {health.data.uptimeSeconds}s
            </span>
          )}
        </dd>
        <dt>Database</dt>
        <dd>
          {health.data
            ? `${health.data.database.driver}: ${health.data.database.status}${health.data.database.latencyMs != null ? ` (${health.data.database.latencyMs} ms)` : ""}`
            : "n/a"}
        </dd>
        <dt>Native runtime</dt>
        <dd>
          {!isNative()
            ? "Not running inside the desktop shell (browser preview)"
            : appInfo.data
              ? `PexVeth ${appInfo.data.version} · Tauri ${appInfo.data.tauriVersion} · ${appInfo.data.os}/${appInfo.data.arch}`
              : appInfo.isError
                ? `Error: ${String((appInfo.error as { message?: string }).message ?? appInfo.error)}`
                : "Loading…"}
        </dd>
        <dt>Local database</dt>
        <dd>{appInfo.data ? `SQLite schema v${appInfo.data.localDbSchemaVersion}` : "n/a"}</dd>
      </dl>
    </section>
  );
}
