/** What agents do for the user while PexVeth is open, whichever screen is showing. Mounted once. */
import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Agent } from "@pexveth/api-contracts";
import { ApiError } from "../../services/api";
import { isNative } from "../../services/native";
import { notify } from "../../stores/notifications";
import { useSession } from "../../stores/session";
import { chatKeys, createConversation, getConversation } from "../chat/api";
import { useChat } from "../chat/store";
import { useReply } from "../chat/useReply";
import { agentKeys, dropReminder, listAgents, listReminders } from "./api";
import { lastCompanion, showCompanion, useDesktop } from "./desktop";

const POLL_MS = 20_000;
const SAY_MS = 25_000;

export function AgentDuties() {
  useReminders();
  useQuestions();
  return null;
}

function useReminders(): void {
  const queryClient = useQueryClient();
  const signedIn = useSession((s) => s.status === "signed_in");
  const { data } = useQuery({ queryKey: agentKeys.reminders, queryFn: listReminders, enabled: signedIn, refetchInterval: POLL_MS, refetchIntervalInBackground: true });
  const busy = useRef(new Set<string>());

  useEffect(() => {
    if (!signedIn) return;
    const timers = (data ?? [])
      .filter((r) => new Date(r.dueAt).getTime() - Date.now() < POLL_MS * 2 && !busy.current.has(r.id))
      .map((r) =>
        setTimeout(
          async () => {
            if (busy.current.has(r.id)) return;
            busy.current.add(r.id);
            try {
              // Claim it first: if another window already did, it was shown there.
              await dropReminder(r.id);
            } catch {
              // Not reachable or already claimed; the next poll tells which.
              busy.current.delete(r.id);
              return;
            }
            const agents = await queryClient.ensureQueryData({ queryKey: agentKeys.list, queryFn: listAgents }).catch((): Agent[] => []);
            const agent = agents.find((a) => a.id === r.agentId);
            notify({ title: agent ? `Reminder from ${agent.name}` : "Reminder", description: r.text, durationMs: null });
            void queryClient.invalidateQueries({ queryKey: agentKeys.reminders });
            if (agent && isNative() && !useDesktop.getState().controlling) {
              await showCompanion(agent);
              useDesktop.setState({ saying: r.text });
              setTimeout(() => useDesktop.getState().saying === r.text && useDesktop.setState({ saying: "" }), SAY_MS);
            }
          },
          Math.max(0, new Date(r.dueAt).getTime() - Date.now()),
        ),
      );
    return () => timers.forEach(clearTimeout);
  }, [data, queryClient, signedIn]);
}

/** Questions typed into the character on the desktop, and the shortcut that calls it. */
function useQuestions(): void {
  const queryClient = useQueryClient();
  const reply = useReply();

  useEffect(() => {
    if (!isNative()) return;

    const ask = async (text: string) => {
      const { companion: agent, chatId } = useDesktop.getState();
      if (!agent) return;
      const say = (answer: string) => useDesktop.setState({ answer });
      if (useChat.getState().streaming) return say("I'm still working on the last message. Ask me again in a moment.");
      say("");
      try {
        const id = chatId ?? (await createConversation(undefined, undefined, undefined, agent.id)).id;
        useDesktop.setState({ chatId: id });
        const load = () => queryClient.fetchQuery({ queryKey: chatKeys.detail(id), queryFn: () => getConversation(id) });
        // Using the PC looks up the chat and its agent in the cache.
        await Promise.all([load(), queryClient.ensureQueryData({ queryKey: agentKeys.list, queryFn: listAgents })]);
        await reply(id, { content: text });
        const last = (await load()).messages.at(-1);
        if (last?.status === "awaiting_approval") say("I need your approval first. Open PexVeth to answer.");
        else if (last?.role !== "assistant" || last.status === "error" || !last.content) say("That didn't work. Open PexVeth to see why.");
        else say(last.content);
      } catch (err) {
        // The chat may have been deleted meanwhile; start a new one next time.
        useDesktop.setState({ chatId: null });
        say(err instanceof ApiError ? err.message : "That didn't work. Please ask again.");
      }
    };

    const summon = async () => {
      try {
        const agents = await queryClient.ensureQueryData({ queryKey: agentKeys.list, queryFn: listAgents });
        const agent = agents.find((a) => a.id === lastCompanion()) ?? agents[0];
        if (!agent) return void notify({ title: "Make an agent first", description: "Then the shortcut brings it to your desktop." });
        await showCompanion(agent);
        await invoke("companion_panel", { open: true });
      } catch (err) {
        notify({ tone: "error", title: "Your agent could not come out", description: err instanceof ApiError ? err.message : "Open PexVeth and try again." });
      }
    };

    const offs = import("@tauri-apps/api/event").then(({ listen }) =>
      Promise.all([listen<string>("companion-ask", (e) => void ask(e.payload)), listen("companion-summon", () => void summon())]),
    );
    return () => void offs.then((list) => list.forEach((off) => off()));
  }, [queryClient, reply]);
}
