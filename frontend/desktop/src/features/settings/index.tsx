import { Activity, Brain, DatabaseBackup, HardDrive, Laptop, CloudDownload, Cpu, Keyboard, Monitor, Moon, MoonStar, MousePointerClick, Palette, Sun, UserRound } from "lucide-react";
import type { ThemePreference } from "@pexveth/shared-types";
import { useLayout, type SettingsSectionId } from "../../stores/layout";
import { AccountSettings } from "../account/AccountSettings";
import { BackupSettings } from "./BackupSettings";
import { BackgroundSettings } from "./BackgroundSettings";
import { DiagnosticsSettings } from "./DiagnosticsSettings";
import { ComputerSettings } from "./ComputerSettings";
import { MemorySettings } from "./MemorySettings";
import { ProvidersSettings } from "./ProvidersSettings";
import { ShortcutsSettings } from "./ShortcutsSettings";
import { LocalModelsSettings } from "./LocalModelsSettings";
import { StorageSettings } from "./StorageSettings";
import { SyncSettings } from "./SyncSettings";
import { RefreshCcw } from "lucide-react";
import { UpdatesSettings } from "./UpdatesSettings";

/** Settings pages that exist. Chat and API keys are managed in their own workspaces. */
const SECTIONS: { id: SettingsSectionId; label: string; icon: typeof Sun }[] = [
  { id: "account", label: "Account", icon: UserRound },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "background", label: "Background", icon: MoonStar },
  { id: "computer", label: "Agents on this PC", icon: MousePointerClick },
  { id: "providers", label: "Providers", icon: Cpu },
  { id: "local-models", label: "Local models", icon: Laptop },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
  { id: "updates", label: "Updates", icon: CloudDownload },
  { id: "sync", label: "Sync", icon: RefreshCcw },
  { id: "backup", label: "Backup", icon: DatabaseBackup },
  { id: "storage", label: "Storage", icon: HardDrive },
  { id: "diagnostics", label: "Diagnostics", icon: Activity },
];

export default function SettingsWorkspace() {
  const section = useLayout((s) => s.settingsSection);
  const setSection = useLayout((s) => s.setSettingsSection);
  return (
    <div className="settings">
      <nav className="settings__nav" aria-label="Settings sections">
        <h1 className="settings__heading">Settings</h1>
        <ul>
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className="settings__link"
                aria-current={section === s.id ? "page" : undefined}
                onClick={() => setSection(s.id)}
              >
                <s.icon size={17} strokeWidth={1.6} aria-hidden />
                {s.label}
              </button>
            </li>
          ))}
        </ul>
        <p className="settings__note">PexVeth {__APP_VERSION__}</p>
      </nav>
      <div className="settings__content">
        {section === "account" && <AccountSettings />}
        {section === "memory" && <MemorySettings />}
        {section === "appearance" && <AppearanceSettings />}
        {section === "background" && <BackgroundSettings />}
        {section === "computer" && <ComputerSettings />}
        {section === "providers" && <ProvidersSettings />}
        {section === "local-models" && <LocalModelsSettings />}
        {section === "shortcuts" && <ShortcutsSettings />}
        {section === "updates" && <UpdatesSettings />}
        {section === "sync" && <SyncSettings />}
        {section === "backup" && <BackupSettings />}
        {section === "storage" && <StorageSettings />}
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
