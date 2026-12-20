import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, ChatStreamEvent, ConversationReplyRequest, StoredMessage } from "@pexveth/api-contracts";
import { useNotifications } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { useChat } from "../chat/store";
import { useDesktop } from "./desktop";
import { fromShareFile, toShareFile } from "./share";
import { greet, step, type Body } from "./Stage";

const native = vi.hoisted(() => ({ invoke: vi.fn(async (): Promise<unknown> => undefined) }));
const heard = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, f: (e: { payload: unknown }) => void) => (heard.set(name, f), () => {}) }));
vi.mock("../../services/native", async (orig) => ({ ...(await orig<object>()), isNative: () => true }));

const replies: [string, ConversationReplyRequest][] = [];
vi.mock("../chat/api", async (orig) => ({
  ...(await orig<object>()),
  // eslint-disable-next-line require-yield -- only its effect on the stored chat matters here
  streamReply: async function* (id: string, request: ConversationReplyRequest): AsyncGenerator<ChatStreamEvent> {
    replies.push([id, request]);
    messages = [{ id: "m1", role: "assistant", content: "**Soup**", status: "complete", modelRef: null, errorCode: null, inputTokens: null, outputTokens: null, latencyMs: null, toolCalls: null, images: null, toolCallId: null, toolName: null, createdAt: at }];
  },
}));
const { AgentDuties } = await import("./AgentDuties");
const { MyAgents } = await import("./MyAgents");

const at = "2026-12-19T00:00:00Z";
const agent: Agent = {
  id: "agt_1", name: "Chef", description: "Plans dinners", instructions: "Cook well.", icon: "chef", color: "coral", modelRef: "openrouter:x", tools: ["memory", "computer", "notebook"],
  starters: ["Dinner?"], routine: { prompt: "Plan dinner", everyHours: 24, nextAt: "2030-01-01T08:00:00.000Z" }, createdAt: at, updatedAt: at,
};
const convo = { id: "cnv_1", title: "New chat", modelRef: null, pinned: false, projectId: null, agentId: "agt_1", createdAt: at, updatedAt: at };
let messages: StoredMessage[];
let reminders: { id: string; agentId: string; text: string; dueAt: string }[];
let notes: { id: string; title: string; content: string; updatedAt: string }[];
const sent: [string, string, unknown][] = [];

beforeEach(() => {
  messages = [];
  reminders = [];
  notes = [{ id: "nte_1", title: "Menu", content: "Monday: soup", updatedAt: at }];
  sent.length = replies.length = 0;
  native.invoke.mockClear();
  useSession.setState({ status: "signed_in" });
  useChat.setState({ activeId: null, streaming: null, modelRef: "auto", allowPaid: false });
  useDesktop.setState({ companion: null, controlling: null, chatId: null, answer: "", saying: "" });
  useNotifications.setState({ items: [] });
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") sent.push([method, url, init?.body]);
    if (url === "/v1/agents") return { agents: [agent] };
    if (url === "/v1/agents/draft") return { draft: { name: "Chef", description: "", instructions: "Cook with jokes.", icon: "chef", color: "gold", tools: ["memory"], starters: [] } };
    if (url.startsWith("/v1/agents/reminders/")) return void (reminders = reminders.filter((r) => !url.endsWith(r.id)));
    if (url === "/v1/agents/reminders") return { reminders };
    if (url === "/v1/agents/agt_1/notes/nte_1") return void (notes = []);
    if (url === "/v1/agents/agt_1/notes") return { notes };
    if (url === "/v1/agents/agt_1/memories") return { memories: [] };
    if (url === "/v1/models") return { models: [] };
    if (url === "/v1/conversations") return method === "POST" ? { conversation: convo } : { conversations: [convo] };
    if (url === "/v1/conversations/cnv_1") return { conversation: { ...convo, instructions: null }, messages };
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof sessionActions.request);
});
afterEach(() => vi.restoreAllMocks());
const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe("moving about", () => {
  const room = { width: 500, height: 100 };
  const body = (over: Partial<Body> = {}): Body => ({ x: 250, y: 0, vx: 0, vy: 0, act: "", left: 0, held: false, shy: 0, ...over });
  const run = (b: Body, seconds: number, roll = () => 0.1) => {
    for (let t = 0; t < seconds; t += 0.016) {
      step(b, 0.016, room, roll);
      if (!(b.x >= 0 && b.x <= room.width && b.y >= 0 && b.y <= room.height)) throw new Error(`left the stage: ${JSON.stringify(b)}`);
    }
  };

  it("walks, turns at the walls, and never leaves the stage however hard it is thrown", () => {
    const walker = body({ x: 5 });
    run(walker, 0.1); // 0.1 means walk left
    expect(walker.act).toBe("walk");
    run(walker, 1);
    expect(walker.vx).toBeGreaterThan(0);
    const thrown = body({ y: 50, vx: 1_100, vy: 1_100, act: "fall" });
    run(thrown, 6);
    expect(thrown.y).toBe(0);
    run(body(), 60, Math.random);
  });

  it("stands still while held or busy", () => {
    const held = body({ y: 40, held: true });
    run(held, 1);
    expect(held.y).toBe(40);
    const busy = body({ act: "walk", vx: 50, left: 3 });
    step(busy, 0.016, room, () => 0.1, false);
    expect(busy).toMatchObject({ act: "", vx: 0, x: 250 });
  });

  it("greets someone it walks into, once", () => {
    const [a, b] = [body({ x: 100, act: "walk", vx: 40 }), body({ x: 140, act: "walk", vx: -40 })];
    greet(a, b, 60);
    expect([a.act, b.act]).toEqual(["wave", "wave"]);
    Object.assign(a, { act: "walk", vx: 40 });
    Object.assign(b, { act: "walk", vx: -40 });
    greet(a, b, 60);
    expect(a.act).toBe("walk");
  });
});

describe("shared agents", () => {
  it("survive the trip without private or far-reaching settings", () => {
    const file = toShareFile(agent);
    expect(file).not.toContain("openrouter");
    expect(file).not.toContain("Plan dinner");
    expect(fromShareFile(file)).toMatchObject({ name: "Chef", instructions: "Cook well.", modelRef: "auto", routine: null, tools: ["memory", "notebook"] });
    for (const bad of ["", "[]", "{}", '{"pexvethAgent":1,"name":"x"}', "x".repeat(100_001)]) expect(() => fromShareFile(bad)).toThrow("not a PexVeth agent");
  });
});

describe("duties", () => {
  it("gives a due reminder once, through the agent's character", async () => {
    reminders = [
      { id: "rem_1", agentId: "agt_1", text: "Take the soup off", dueAt: new Date(Date.now() - 1_000).toISOString() },
      { id: "rem_2", agentId: "agt_1", text: "Later", dueAt: new Date(Date.now() + 3_600_000).toISOString() },
    ];
    show(<AgentDuties />);
    await waitFor(() => expect(useDesktop.getState().saying).toBe("Take the soup off"));
    expect(useNotifications.getState().items).toMatchObject([{ title: "Reminder from Chef", description: "Take the soup off", durationMs: null }]);
    expect(sent).toEqual([["DELETE", "/v1/agents/reminders/rem_1", undefined]]);
    expect(useDesktop.getState().companion?.name).toBe("Chef");
  });

  it("answers a question typed on the desktop, keeping one chat", async () => {
    useDesktop.setState({ companion: agent });
    show(<AgentDuties />);
    await waitFor(() => expect(heard.has("companion-ask")).toBe(true));
    act(() => heard.get("companion-ask")!({ payload: "dinner?" }));
    await waitFor(() => expect(useDesktop.getState().answer).toBe("**Soup**"));
    act(() => heard.get("companion-ask")!({ payload: "and tomorrow?" }));
    await waitFor(() => expect(replies).toHaveLength(2));
    expect(replies.map(([id, r]) => [id, r.content])).toEqual([["cnv_1", "dinner?"], ["cnv_1", "and tomorrow?"]]);
    expect(sent.filter(([, url]) => url === "/v1/conversations")).toHaveLength(1);
    // The user's own view is left alone.
    expect(useChat.getState().activeId).toBeNull();
  });

  it("comes out and opens its question box when called", async () => {
    show(<AgentDuties />);
    await waitFor(() => expect(heard.has("companion-summon")).toBe(true));
    act(() => heard.get("companion-summon")!({ payload: null }));
    await waitFor(() => expect(native.invoke).toHaveBeenLastCalledWith("companion_panel", { open: true }));
    expect(useDesktop.getState().companion?.id).toBe("agt_1");
  });
});

describe("the library", () => {
  it("runs a routine now, in a new chat", async () => {
    show(<MyAgents />);
    fireEvent.click(await screen.findByRole("button", { name: "Run Chef's routine now" }));
    await waitFor(() => expect(replies).toMatchObject([["cnv_1", { content: "Plan dinner" }]]));
    expect(useChat.getState().activeId).toBe("cnv_1");
  });

  it("changes an agent from a wish, keeps its PC access, and can undo; saving stays with the user", async () => {
    show(<MyAgents />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Chef" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Chef" });
    const wish = within(dialog).getByLabelText("Change it in your own words");
    fireEvent.change(wish, { target: { value: "be funnier" } });
    fireEvent.keyDown(wish, { key: "Enter" });
    const text = within(dialog).getByLabelText("Personality and instructions") as HTMLTextAreaElement;
    await waitFor(() => expect(text.value).toBe("Cook with jokes."));
    expect((within(dialog).getByRole("checkbox", { name: /This computer/ }) as HTMLInputElement).checked).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]![2]).toMatchObject({ idea: "be funnier", current: { instructions: "Cook well." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(text.value).toBe("Cook well.");
  });

  it("shows the notebook, and deleting a note takes two clicks", async () => {
    show(<MyAgents />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Chef" }));
    expect(await screen.findByText("Monday: soup")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    expect(await screen.findByText(/Empty\. Ask it/)).toBeTruthy();
  });
});
