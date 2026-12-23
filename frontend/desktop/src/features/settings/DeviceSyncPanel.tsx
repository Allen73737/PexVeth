import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Laptop, Link2, RefreshCcw, Smartphone, X } from "lucide-react";
import { API_PATHS, DeviceSyncStateResponseSchema, PairCodeResponseSchema, type PairCodeResponse, type SyncCommand, type SyncedDevice } from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { getLocalDeviceId } from "../../hooks/useDeviceSync";
import { BACKEND_URL } from "../../services/backend";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { useChat } from "../chat/store";
import { newId, useAssistant } from "../studio/assistant-store";
import { useStudio } from "../studio/store";

const DEVICE_SYNC_KEY = ["device-sync", "state"] as const;
const when = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

/**
 * Live Device Sync & Phone/Web Companion panel inside Settings → Sync.
 * Pair a phone or browser with a single-use code, resume any chat or coding session across
 * devices, and review coding prompts/edits queued from your phone.
 */
export function DeviceSyncPanel() {
  const status = useSession((s) => s.status);
  const queryClient = useQueryClient();
  const [pair, setPair] = useState<PairCodeResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const thisDeviceId = getLocalDeviceId();

  const state = useQuery({
    queryKey: DEVICE_SYNC_KEY,
    queryFn: async () => DeviceSyncStateResponseSchema.parse(await sessionActions.request(API_PATHS.deviceSyncState)),
    enabled: status === "signed_in",
    refetchInterval: 10_000,
  });

  const makePair = useMutation({
    mutationFn: async () => PairCodeResponseSchema.parse(await sessionActions.request(API_PATHS.deviceSyncPairCode, { method: "POST" })),
    onSuccess: (res) => {
      setPair(res);
      notify({ tone: "success", title: "Pairing code ready", description: "Valid once for 10 minutes." });
    },
    onError: (err) => notify({ tone: "error", title: "Could not create pairing code", description: err.message }),
  });

  const updateCmd = useMutation({
    mutationFn: (v: { id: string; status: "applied" | "dismissed" }) =>
      sessionActions.request(API_PATHS.deviceSyncCommand.replace(":commandId", encodeURIComponent(v.id)), {
        method: "PATCH",
        body: { status: v.status },
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: DEVICE_SYNC_KEY }),
  });

  if (status !== "signed_in") return null;

  const continueChat = (id: string) => {
    useChat.getState().setActive(id);
    useLayout.getState().setActiveWorkspace("chat");
  };

  const continueCoding = (dev: SyncedDevice) => {
    const snap = dev.studioSnapshot;
    if (!snap) return;
    const studio = useStudio.getState();
    useLayout.getState().setActiveWorkspace("studio");
    studio.setAssistantOpen(true);
    if (studio.root && snap.activePath) void studio.openFile(snap.activePath);
    if (snap.assistantMessages.length && useAssistant.getState().messages.length === 0) {
      for (const m of snap.assistantMessages) {
        useAssistant.getState().push({ id: m.id, role: m.role, content: m.content, ...(m.model ? { model: m.model } : {}) });
      }
    }
    notify({ tone: "success", title: `Opened coding session from ${dev.deviceName}` });
  };

  const handleCommand = async (cmd: SyncCommand) => {
    if (cmd.kind === "open_chat" && cmd.payload.conversationId) {
      continueChat(cmd.payload.conversationId);
    } else if (cmd.kind === "studio_prompt" && cmd.payload.prompt) {
      useLayout.getState().setActiveWorkspace("studio");
      useStudio.getState().setAssistantOpen(true);
      useAssistant.getState().push({ id: newId("msg"), role: "user", content: `[From ${cmd.fromDevice}]\n${cmd.payload.prompt}` });
      notify({ tone: "success", title: "Coding prompt added to Studio Assistant" });
    } else if (cmd.kind === "studio_edit" && cmd.payload.path && cmd.payload.content !== undefined) {
      useLayout.getState().setActiveWorkspace("studio");
      useStudio.getState().setAssistantOpen(true);
      // Queue as a reviewed pexveth-file proposal so disk is never modified without the user's click.
      useAssistant.getState().push({
        id: newId("msg"),
        role: "assistant",
        content: `Proposed edit from **${cmd.fromDevice}** — review and click Apply:\n\n\`\`\`pexveth-file path=${cmd.payload.path}\n${cmd.payload.content}\n\`\`\``,
      });
      notify({ tone: "info", title: `Review edit for ${cmd.payload.path} in Studio` });
    }
    await updateCmd.mutateAsync({ id: cmd.id, status: "applied" });
  };

  const pairUrl = pair ? `${BACKEND_URL}${pair.companionPath}` : null;
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="hub__panel" style={{ marginBottom: 20 }}>
      <div className="hub__panel-head">
        <div>
          <h3 className="panel__title">Live Phone &amp; Web Sync</h3>
          <p className="panel__hint">
            Pair a phone or browser to continue active chats, inspect open coding tabs and terminal output, or send coding prompts and file edits back to this PC for review.
          </p>
        </div>
        <div className="button-row">
          <Button size="sm" variant="ghost" icon={<RefreshCcw size={13} />} onClick={() => void state.refetch()}>
            Refresh
          </Button>
          <Button size="sm" variant="primary" icon={<Link2 size={13} />} disabled={makePair.isPending} onClick={() => makePair.mutate()}>
            {makePair.isPending ? "Generating…" : "Pair phone / browser"}
          </Button>
        </div>
      </div>

      {pair && pairUrl && (
        <div className="callout" role="status" style={{ marginTop: 12 }}>
          <p style={{ margin: "0 0 6px" }}>
            Pairing code (single-use, expires in 10 min): <strong className="pv-selectable">{pair.code}</strong>
          </p>
          <div className="agent-change__row">
            <code className="pv-selectable" style={{ flex: 1, overflowWrap: "anywhere" }}>
              {pairUrl}
            </code>
            <IconButton label="Copy pairing link" onClick={() => copy(pairUrl)}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </IconButton>
          </div>
          <p className="muted" style={{ margin: "6px 0 0", fontSize: 12 }}>
            From another device on the same network or tunnel (e.g. Tailscale or a hosted server), replace <code>127.0.0.1</code> with your PC&apos;s reachable address.
          </p>
        </div>
      )}

      <h4 className="panel__title" style={{ fontSize: 14, marginTop: 16 }}>
        Connected devices
      </h4>
      {state.isPending ? (
        <Spinner label="Loading synced devices" />
      ) : state.isError ? (
        <p className="callout callout--error">{state.error.message}</p>
      ) : state.data.devices.length === 0 ? (
        <p className="muted">No devices synced yet.</p>
      ) : (
        <ul className="memory-list" style={{ marginTop: 8 }}>
          {state.data.devices.map((d) => {
            const Icon = d.platform === "windows" ? Laptop : Smartphone;
            const isHere = d.id === thisDeviceId;
            return (
              <li key={d.id} className="memory-item">
                <Icon size={15} strokeWidth={1.6} aria-hidden />
                <div className="memory-item__text">
                  <strong>
                    {d.deviceName}
                    {isHere ? " (this device)" : ""}
                  </strong>{" "}
                  <span className="badge">{d.platform}</span>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {d.activeWorkspace} · seen {when.format(new Date(d.lastSeenAt))}
                    {d.studioSnapshot?.projectName ? ` · coding ${d.studioSnapshot.projectName}${d.studioSnapshot.activePath ? ` (${d.studioSnapshot.activePath})` : ""}` : ""}
                  </div>
                </div>
                {!isHere && d.activeConversationId && (
                  <Button size="sm" onClick={() => continueChat(d.activeConversationId!)}>
                    Continue chat
                  </Button>
                )}
                {!isHere && d.studioSnapshot && (
                  <Button size="sm" onClick={() => continueCoding(d)}>
                    Continue coding
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!!state.data?.commands.length && (
        <>
          <h4 className="panel__title" style={{ fontSize: 14, marginTop: 16 }}>
            Incoming from phone / browser ({state.data.commands.length})
          </h4>
          <ul className="memory-list" style={{ marginTop: 8 }}>
            {state.data.commands.map((cmd) => (
              <li key={cmd.id} className="memory-item">
                <span className="badge">{cmd.kind}</span>
                <div className="memory-item__text">
                  <strong>{cmd.fromDevice}</strong>:{" "}
                  <span className="muted">{cmd.payload.prompt ?? cmd.payload.path ?? cmd.payload.conversationId ?? ""}</span>
                </div>
                <Button size="sm" variant="primary" onClick={() => void handleCommand(cmd)}>
                  {cmd.kind === "studio_edit" ? "Review in Studio" : "Open"}
                </Button>
                <IconButton label="Dismiss" onClick={() => updateCmd.mutate({ id: cmd.id, status: "dismissed" })}>
                  <X size={14} />
                </IconButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
