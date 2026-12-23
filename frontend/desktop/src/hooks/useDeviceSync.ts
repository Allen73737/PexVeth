import { useEffect, useRef } from "react";
import { API_PATHS, DeviceSyncStateResponseSchema, type StudioSyncSnapshot } from "@pexveth/api-contracts";
import { useChat } from "../features/chat/store";
import { useAssistant } from "../features/studio/assistant-store";
import { useStudio } from "../features/studio/store";
import { isNative } from "../services/native";
import { useLayout } from "../stores/layout";
import { notify } from "../stores/notifications";
import { sessionActions, useSession } from "../stores/session";

const DEVICE_ID_KEY = "pexveth.device.id";

export function getLocalDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.length >= 4) return existing;
    const id = `dev_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return "dev_local";
  }
}

export function buildStudioSnapshot(): StudioSyncSnapshot | null {
  const studio = useStudio.getState();
  if (!studio.root) return null;
  const assistant = useAssistant.getState();
  const lastRun = studio.runs.at(-1);
  return {
    projectName: studio.root.name,
    activePath: studio.activePath,
    tabs: studio.tabs
      .filter((t) => t.status === "ready" && !t.binary)
      .slice(0, 12)
      .map((t) => ({
        path: t.path,
        content: t.content.slice(0, 40_000),
        modified: t.content !== t.saved,
      })),
    assistantMessages: assistant.messages
      .filter((m) => !m.internal && m.content)
      .slice(-24)
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content.slice(0, 20_000),
        ...(m.model ? { model: m.model } : {}),
      })),
    lastRun: lastRun
      ? {
          command: lastRun.command.slice(0, 1_000),
          output: lastRun.output.slice(-16_000),
          exitCode: lastRun.exitCode,
          running: lastRun.running,
          dir: lastRun.dir,
        }
      : null,
  };
}

/**
 * Periodically publishes this device's active workspace, chat, and Studio coding state so a
 * phone or browser Companion can continue seamlessly, and alerts when remote commands arrive.
 */
export function useDeviceSync() {
  const status = useSession((s) => s.status);
  const seenCmds = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (status !== "signed_in") return;
    let cancelled = false;
    const deviceId = getLocalDeviceId();
    const deviceName = isNative() ? "PexVeth Desktop" : "PexVeth Web";
    const platform = isNative() ? "windows" : "web";

    const beat = async () => {
      if (cancelled) return;
      try {
        await sessionActions.request(API_PATHS.deviceSyncHeartbeat, {
          method: "PUT",
          body: {
            deviceId,
            deviceName,
            platform,
            activeWorkspace: useLayout.getState().activeWorkspace,
            activeConversationId: useChat.getState().activeId,
            studioSnapshot: buildStudioSnapshot(),
          },
        });
      } catch {
        // Offline or backend restarting; retry next tick.
      }
    };

    const pollCommands = async () => {
      if (cancelled) return;
      try {
        const res = DeviceSyncStateResponseSchema.parse(await sessionActions.request(API_PATHS.deviceSyncState));
        for (const cmd of res.commands) {
          if (seenCmds.current.has(cmd.id)) continue;
          seenCmds.current.add(cmd.id);
          const label =
            cmd.kind === "studio_prompt"
              ? "Coding prompt queued"
              : cmd.kind === "studio_edit"
                ? `Edit queued for ${cmd.payload.path ?? "file"}`
                : "Chat handoff requested";
          notify({ tone: "info", title: `From ${cmd.fromDevice}`, description: `${label}. Open Settings → Sync to continue.` });
        }
      } catch {
        // Ignore transient poll errors.
      }
    };

    void beat();
    void pollCommands();
    const beatTimer = setInterval(() => void beat(), 20_000);
    const pollTimer = setInterval(() => void pollCommands(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(beatTimer);
      clearInterval(pollTimer);
    };
  }, [status]);
}
