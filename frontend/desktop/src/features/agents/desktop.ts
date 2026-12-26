/**
 * Agents outside the PexVeth window: the companion on the desktop, and using other apps (D-019).
 * The rules for what an agent may do are enforced in Rust (src-tauri/src/computer.rs); this file
 * only passes the model's requests along and reports what came back.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { COMPUTER_TOOL, type Agent, type ConversationDetail } from "@pexveth/api-contracts";
import { notify } from "../../stores/notifications";
import { isNative } from "../../services/native";
import { chatKeys } from "../chat/api";
import { useChat, type StreamingReply } from "../chat/store";
import { useVoice, type VoicePhase } from "../chat/voice";
import { agentKeys } from "./api";
import type { Mood } from "./Face";
import { useLimits } from "./limits";

/** Mirrors `Look` in src-tauri/src/companion.rs. */
export interface Look extends Pick<Agent, "name" | "icon" | "color"> {
  mood: Mood;
  text: string;
  answer: string;
  wander: boolean;
  /** Whether the question box is open. Decided in Rust. */
  panel?: boolean;
}

export const useDesktop = create<{
  /** The agent shown on the desktop, if any. */
  companion: Agent | null;
  /** The agent that may use the PC right now, if any. */
  controlling: Agent | null;
  /** The companion's chat and its last reply there. */
  chatId: string | null;
  answer: string;
  /** A reminder it is giving right now. */
  saying: string;
}>()(() => ({ companion: null, controlling: null, chatId: null, answer: "", saying: "" }));

const LAST = "pv.companion";
/** The agent that was last on the desktop, for the shortcut. */
export const lastCompanion = () => localStorage.getItem(LAST);

const lookOf = (agent: Agent, mood: Mood = "idle", text = "", answer = ""): Look => ({
  name: agent.name,
  icon: agent.icon,
  color: agent.color,
  mood,
  text,
  answer,
  wander: !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
});

export async function showCompanion(agent: Agent): Promise<void> {
  try {
    await invoke("companion_show", { look: lookOf(agent) });
    if (useDesktop.getState().companion?.id !== agent.id) useDesktop.setState({ companion: agent, chatId: null, answer: "", saying: "" });
    localStorage.setItem(LAST, agent.id);
  } catch (err) {
    notify({ tone: "error", title: `${agent.name} could not come out`, description: message(err) });
  }
}

export async function hideCompanion(): Promise<void> {
  await invoke("companion_hide");
}

export const stopComputer = () => invoke<void>("computer_stop");

const message = (err: unknown) => (err && typeof err === "object" && "message" in err ? String(err.message) : String(err));
const stopped = (err: unknown) => !!err && typeof err === "object" && "code" in err && err.code === "stopped";

const VERBS: Record<string, string> = { look: "Looking…", open: "Opening an app…", switch: "Switching window…", click: "Clicking…", type: "Typing…", key: "Pressing a key…", see: "Looking closely…", point: "Pointing…" };

/** What the agent is visibly doing, from the chat and voice state. */
export function moodOf(streaming: Pick<StreamingReply, "text" | "tools" | "error"> | null, voice: VoicePhase, step: string): { mood: Mood; text: string } {
  if (step) return { mood: "working", text: step };
  if (voice === "listening") return { mood: "listening", text: "Listening…" };
  if (voice === "speaking") return { mood: "speaking", text: "" };
  if (voice === "transcribing") return { mood: "thinking", text: "" };
  if (!streaming || streaming.error) return { mood: "idle", text: "" };
  if (streaming.tools.some((t) => t.state === "running")) return { mood: "working", text: "Working…" };
  return { mood: streaming.text ? "speaking" : "thinking", text: "" };
}

const useStep = create<{ step: string }>()(() => ({ step: "" }));

export function useAgentMood() {
  const streaming = useChat((s) => s.streaming);
  const phase = useVoice((s) => s.phase);
  const step = useStep((s) => s.step);
  return moodOf(streaming, phase, step);
}

/** Keeps the companion in step with the chat, and the UI in step with Rust. Mounted once. */
export function useDesktopSync(): void {
  const companion = useDesktop((s) => s.companion);
  const answer = useDesktop((s) => s.answer);
  const saying = useDesktop((s) => s.saying);
  const { mood, text } = useAgentMood();
  useEffect(() => {
    if (companion) void invoke("companion_show", { look: lookOf(companion, mood, text || saying, answer) });
  }, [companion, mood, text, saying, answer]);
  useEffect(() => {
    if (!isNative()) return;
    const offs = import("@tauri-apps/api/event").then(({ listen }) =>
      Promise.all([
        listen("companion-hidden", () => useDesktop.setState({ companion: null })),
        listen("computer-ended", () => useDesktop.setState({ controlling: null })),
      ]),
    );
    return () => void offs.then((list) => list.forEach((off) => off()));
  }, []);
}

export interface Decision {
  id: string;
  approve: boolean;
  /** The call itself; needed for `use_computer`, which this app carries out. */
  call?: { name: string; arguments: string };
  output?: string;
  /** A picture of the window (data: URL), for the next answer only. */
  image?: string;
}

/** Models sometimes send numbers as text, or leave the arguments empty. */
export function parseAction(args: string): Record<string, unknown> {
  const action = JSON.parse(args || "{}") as Record<string, unknown>;
  for (const k of ["element", "x", "y"]) if (typeof action[k] === "string") action[k] = Number(action[k]);
  return action;
}

/**
 * Carries out approved computer steps and attaches what happened. If the user refuses, presses Esc
 * or the time runs out, that step and the rest are reported as declined.
 */
export async function carryOut(decisions: Decision[], conversationId: string, queryClient: QueryClient): Promise<Omit<Decision, "call">[]> {
  const agentId = queryClient.getQueryData<ConversationDetail>(chatKeys.detail(conversationId))?.conversation.agentId;
  const agent = queryClient.getQueryData<Agent[]>(agentKeys.list)?.find((a) => a.id === agentId);
  const out: Omit<Decision, "call">[] = [];
  let halted = false;
  for (const { call, ...decision } of decisions) {
    if (!decision.approve || call?.name !== COMPUTER_TOOL) {
      out.push(decision);
      continue;
    }
    if (halted || !agent) {
      out.push({ ...decision, approve: false });
      continue;
    }
    try {
      const action = parseAction(call.arguments);
      // Returns at once while a permission is still running.
      if (!(await invoke<boolean>("computer_grant", { look: lookOf(agent, "working"), limits: useLimits.getState() }))) {
        halted = true;
        out.push({ ...decision, approve: false });
        continue;
      }
      useDesktop.setState({ companion: agent, controlling: agent });
      useStep.setState({ step: VERBS[String(action.action)] ?? "Working…" });
      const { text, picture } = await invoke<{ text: string; picture: string | null }>("computer_act", { action });
      out.push({ ...decision, output: text, ...(picture ? { image: picture } : {}) });
    } catch (err) {
      halted = stopped(err);
      out.push(halted ? { ...decision, approve: false } : { ...decision, output: `Error: ${message(err)}` });
    } finally {
      useStep.setState({ step: "" });
    }
  }
  return out;
}
