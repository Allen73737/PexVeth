import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Meeting } from "@pexveth/api-contracts";
import { StatusBar } from "../../components/StatusBar";
import { ApiError } from "../../services/api";
import { FRAME } from "../../services/audio";
import { useLayout } from "../../stores/layout";
import { useNotifications } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { useChat } from "../chat/store";
import { meetingToMarkdown } from "./Meetings";
import { discardWaiting, stopMeeting, useRecorder } from "./recorder";
import KnowledgeWorkspace from "./index";

let nodes: { port: { onmessage: ((e: { data: Float32Array }) => void) | null } }[] = [];
let tracks: { stop: ReturnType<typeof vi.fn>; enabled: boolean; end: () => void }[] = [];
const stream = (audio: number, video = 0) => {
  const make = () => {
    const t = { stop: vi.fn(), enabled: true, end: () => {}, addEventListener: (_: string, f: () => void) => void (t.end = f) };
    tracks.push(t);
    return t;
  };
  const [a, v] = [Array.from({ length: audio }, make), Array.from({ length: video }, make)];
  return { getAudioTracks: () => a, getVideoTracks: () => v, getTracks: () => [...a, ...v] };
};
const media = { getUserMedia: vi.fn(), getDisplayMedia: vi.fn() };

let uses: "local" | "groq" | null;
let saved: Meeting;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let audioFails: Error | null;

beforeEach(() => {
  nodes = [];
  tracks = [];
  calls = [];
  uses = "local";
  audioFails = null;
  saved = { id: "mtg_1", title: "Launch", createdAt: "2026-12-26T10:00:00Z", hasNotes: false, minutes: 0, lines: [], notes: "", conversationId: null };
  media.getUserMedia.mockImplementation(async () => stream(1));
  media.getDisplayMedia.mockImplementation(async () => stream(1, 1));
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { mediaDevices: media }));
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: async () => {} };
    destination = {};
    createMediaStreamSource = () => ({ connect: (n: unknown) => n });
    close = async () => {};
  });
  vi.stubGlobal("AudioWorkletNode", class {
    port = { onmessage: null };
    connect = () => {};
    constructor() {
      nodes.push(this);
    }
  });
  useSession.setState({ status: "signed_in" } as never);
  useNotifications.setState({ items: [] });
  useChat.setState({ modelRef: "ollama:qwen", allowPaid: false });
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, ...(init?.body ? { body: init.body } : {}) });
    if (url === "/v1/voice") return { uses };
    if (url === "/v1/knowledge/folders") return { folders: [], available: true };
    if (url === "/v1/meetings" && method === "GET") return { meetings: calls.some((c) => c.method === "POST") ? [saved] : [] };
    if (url === "/v1/meetings") saved = { ...saved, title: String(init!.body!.title) };
    if (url.endsWith("/audio")) {
      if (audioFails) throw audioFails;
      saved = { ...saved, minutes: 1, lines: [...saved.lines, { at: Number(init!.body!.at), who: init!.body!.who as "me", text: `Words ${saved.lines.length + 1}` }] };
      return { text: "Words" };
    }
    if (url.endsWith("/notes")) saved = { ...saved, hasNotes: true, notes: "## Decisions\n- Launch in May" };
    if (url.endsWith("/chat")) saved = { ...saved, conversationId: "cnv_1" };
    if (method === "PATCH") saved = { ...saved, ...init!.body };
    return { meeting: saved };
  }) as typeof sessionActions.request);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <KnowledgeWorkspace />
      <StatusBar resolvedTheme="dark" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Meeting notes" }));
});
afterEach(async () => {
  await stopMeeting();
  discardWaiting();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const hear = (node: number, level: number, tenths: number) => act(() => {
  for (let i = 0; i < tenths; i++) nodes[node]!.port.onmessage!({ data: new Float32Array(FRAME).fill(level) });
});
const record = async (name = "Launch plan") => {
  fireEvent.change(await screen.findByLabelText("Meeting name"), { target: { value: name } });
  await waitFor(() => expect((screen.getByRole("button", { name: "Record" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
};

it("records both sides, writes them down while talking, then makes notes to keep or discuss", async () => {
  expect(await screen.findByText(/isn't sent anywhere/)).toBeTruthy();
  await record();
  expect(await screen.findByText("Microphone and PC sound")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Recording a meeting/ })).toBeTruthy();
  // The picture of the shared screen is switched off.
  expect(tracks.map((t) => t.enabled)).toEqual([true, false, true]);
  hear(0, 0.1, 10);
  hear(0, 0, 25);
  hear(1, 0.1, 30);
  await screen.findByText("Words 1");
  expect(calls.filter((c) => c.url.endsWith("/audio")).map((c) => [c.body!.who, c.body!.at])).toEqual([["me", 0]]);
  expect(String(calls.find((c) => c.url.endsWith("/audio"))!.body!.audio)).toMatch(/^data:audio\/wav;base64,UklGR/);

  // Stopping writes down what the pause hadn't ended yet, and lets go of the microphone.
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await screen.findByText("Words 2");
  expect(calls.filter((c) => c.url.endsWith("/audio")).at(-1)!.body!.who).toBe("them");
  expect(tracks.every((t) => t.stop.mock.calls.length === 1)).toBe(true);
  await waitFor(() => expect(screen.queryByRole("button", { name: /Recording a meeting/ })).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Write notes" }));
  await screen.findByText("Launch in May");
  expect(calls.find((c) => c.url.endsWith("/notes"))!.body).toEqual({ model: "ollama:qwen", allowPaid: false });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), { target: { value: "Launch in June" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Launch in June");
  expect(meetingToMarkdown(saved)).toContain("Launch in June\n\n## Transcript\n\n**Me** (0:00): Words 1\n\n**Others** (0:00): Words 2");
  fireEvent.click(screen.getByRole("button", { name: "Ask about it" }));
  await waitFor(() => expect(useLayout.getState().activeWorkspace).toBe("chat"));
  expect(useChat.getState().activeId).toBe("cnv_1");
});

it("keeps speech while it can't be written down, and tries again", async () => {
  fireEvent.click(await screen.findByRole("checkbox"));
  audioFails = new ApiError("upstream_error", "Whisper on this PC stopped answering.", 502);
  await record();
  await screen.findByText("Microphone only");
  hear(0, 0.1, 10);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(await screen.findByText(/stopped answering. 1 piece is waiting/)).toBeTruthy();
  audioFails = null;
  fireEvent.click(screen.getByRole("button", { name: "Try now" }));
  await screen.findByText("Words 1");
  expect(useRecorder.getState().phase).toBe("off");
});

it("stops when the meeting was deleted meanwhile", async () => {
  audioFails = new ApiError("not_found", "Meeting not found", 404);
  await record();
  await screen.findByText("Microphone and PC sound");
  hear(0, 0.1, 10);
  hear(0, 0, 25);
  await waitFor(() => expect(useRecorder.getState().phase).toBe("off"));
  expect(useNotifications.getState().items.at(-1)?.title).toBe("The recording stopped");
});

it("leaves nothing behind when the sound wasn't shared", async () => {
  media.getDisplayMedia.mockImplementation(async () => stream(0, 1));
  await record();
  await waitFor(() => expect(useNotifications.getState().items.at(-1)?.description).toContain("Also share system audio"));
  expect(tracks.map((t) => t.stop.mock.calls.length)).toEqual([1]);
  expect(calls.some((c) => c.method === "POST")).toBe(false);
  expect(useRecorder.getState().phase).toBe("off");
});

it("explains what to install when nothing can turn speech into text", async () => {
  uses = null;
  fireEvent.click(screen.getByRole("button", { name: "Find" }));
  fireEvent.click(screen.getByRole("button", { name: "Meeting notes" }));
  expect(await screen.findByText("whisper-server -m ggml-small.bin")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Record" }) as HTMLButtonElement).disabled).toBe(true);
  uses = "groq";
  fireEvent.click(screen.getByRole("button", { name: "Look again" }));
  expect(await screen.findByText(/Speech is sent to Groq/)).toBeTruthy();
});
