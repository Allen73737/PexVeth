import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPUTER_TOOL, type Agent, type ChatStreamEvent, type ConversationReplyRequest } from "@pexveth/api-contracts";
import { chatKeys } from "../chat/api";
import { useChat } from "../chat/store";
import { listenState, speakable } from "../chat/voice";
import { agentKeys } from "./api";
import { ControlBanner } from "./ControlBanner";
import { moodOf, parseAction, useDesktop } from "./desktop";
import { AgentFace } from "./Face";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("../../services/native", async (orig) => ({ ...(await orig<object>()), isNative: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const sent: ConversationReplyRequest[] = [];
let replies: ChatStreamEvent[][];
vi.mock("../chat/api", async (orig) => ({
  ...(await orig<object>()),
  streamReply: async function* (_id: string, request: ConversationReplyRequest) {
    sent.push(request);
    yield* replies.shift() ?? [];
  },
}));
const { useReply } = await import("../chat/useReply");

const agent = { id: "agt_1", name: "Pal", icon: "compass", color: "lime" } as Agent;
const asks = (id: string, args: object, name = COMPUTER_TOOL): ChatStreamEvent => ({
  type: "tool_approval",
  messageId: "m",
  calls: [{ id, name, arguments: JSON.stringify(args), summary: "" }],
});

let client: QueryClient;
beforeEach(() => {
  sent.length = 0;
  native.invoke.mockReset();
  useChat.setState({ streaming: null, modelRef: "auto", allowPaid: false, toolsEnabled: false });
  useDesktop.setState({ companion: null, controlling: null });
  client = new QueryClient();
  client.setQueryData(chatKeys.detail("cnv_1"), { conversation: { id: "cnv_1", agentId: "agt_1" }, messages: [] });
  client.setQueryData(agentKeys.list, [agent]);
});
afterEach(() => client.clear());

async function ask(content: string) {
  const { result } = renderHook(() => useReply(), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await act(() => result.current("cnv_1", { content }));
}

describe("an agent using the PC", () => {
  it("carries out each step, sends back what it saw, and stops when the agent is done", async () => {
    replies = [[asks("c1", { action: "open", app: "Notepad" })], [asks("c2", { action: "click", element: "3" })], [{ type: "delta", text: "Done" }]];
    native.invoke.mockImplementation(async (cmd: string, args: { action: { action: string } }) => (cmd === "computer_grant" ? true : cmd === "computer_act" ? { text: `after ${args.action.action}`, picture: args.action.action === "see" ? "data:image/png;base64,AAAA" : null } : undefined));
    await ask("open notepad");
    expect(sent.map((r) => r.toolDecisions)).toEqual([undefined, [{ id: "c1", approve: true, output: "after open" }], [{ id: "c2", approve: true, output: "after click" }]]);
    expect(sent.every((r) => r.computer)).toBe(true);
    expect(native.invoke).toHaveBeenCalledWith("computer_act", { action: { action: "click", element: 3 } });
    expect(useDesktop.getState().controlling?.name).toBe("Pal");
  });

  it("sends a picture only for the step that asked for one", async () => {
    replies = [[asks("c1", { action: "see" })], [asks("c2", { action: "point", x: "500", y: 20 })], []];
    native.invoke.mockImplementation(async (cmd: string, args: { action: { action: string } }) => (cmd === "computer_grant" ? true : cmd === "computer_act" ? { text: "ok", picture: args.action.action === "see" ? "data:image/png;base64,AAAA" : null } : undefined));
    await ask("play");
    expect(sent.map((r) => r.toolDecisions)).toEqual([undefined, [{ id: "c1", approve: true, output: "ok", image: "data:image/png;base64,AAAA" }], [{ id: "c2", approve: true, output: "ok" }]]);
    expect(native.invoke).toHaveBeenCalledWith("computer_act", { action: { action: "point", x: 500, y: 20 } });
  });

  it("sends the user's limits with the request for permission, chosen from the apps that are open", async () => {
    const { ComputerSettings } = await import("../settings/ComputerSettings");
    const { useLimits } = await import("./limits");
    native.invoke.mockImplementation(async (cmd: string) => (cmd === "computer_apps" ? [{ exe: "notepad", title: "Untitled" }] : cmd === "computer_grant" ? true : { text: "ok", picture: null }));
    render(<QueryClientProvider client={client}><ComputerSettings /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("checkbox", { name: /every step/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Only in apps/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /notepad/ }));
    replies = [[asks("c1", { action: "look" })], []];
    await ask("look");
    expect(native.invoke).toHaveBeenCalledWith("computer_grant", expect.objectContaining({ limits: { askEveryStep: true, only: ["notepad"] } }));
    useLimits.setState({ askEveryStep: false, only: null });
  });

  it("does nothing on the PC when the user says no", async () => {
    replies = [[asks("c1", { action: "look" })], []];
    native.invoke.mockResolvedValue(false);
    await ask("look");
    expect(sent[1]?.toolDecisions).toEqual([{ id: "c1", approve: false }]);
    expect(native.invoke.mock.calls.some(([cmd]) => cmd === "computer_act")).toBe(false);
  });

  it("reports a refused step to the agent, but Esc ends the whole task", async () => {
    replies = [[asks("c1", { action: "type", element: 2, text: "x" })], [asks("c2", { action: "look" })], []];
    const errors = [{ code: "forbidden", message: "that is a password field" }, { code: "stopped", message: "stopped" }];
    native.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "computer_act") throw errors.shift();
      return true;
    });
    await ask("log in");
    expect(sent[1]?.toolDecisions).toEqual([{ id: "c1", approve: true, output: "Error: that is a password field" }]);
    expect(sent[2]?.toolDecisions).toEqual([{ id: "c2", approve: false }]);
  });

  it("leaves other tools to the user's own approval", async () => {
    replies = [[asks("c1", { url: "https://example.com" }, "fetch_url")]];
    await ask("fetch");
    expect(sent).toHaveLength(1);
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it("shows who is in control, with a way to stop", () => {
    render(<ControlBanner />);
    expect(screen.queryByRole("status")).toBeNull();
    act(() => useDesktop.setState({ controlling: agent }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(screen.getByRole("status").textContent).toContain("Pal can use this computer");
    expect(native.invoke).toHaveBeenCalledWith("computer_stop");
  });
});

describe("the character", () => {
  it("shows what the agent is doing", () => {
    const idle = { text: "", tools: [], error: null };
    expect(moodOf(null, "off", "").mood).toBe("idle");
    expect(moodOf(idle, "off", "").mood).toBe("thinking");
    expect(moodOf({ ...idle, text: "Hi" }, "off", "").mood).toBe("speaking");
    expect(moodOf(null, "listening", "").mood).toBe("listening");
    expect(moodOf(idle, "off", "Clicking…")).toEqual({ mood: "working", text: "Clicking…" });
    const { container } = render(<AgentFace agent={agent} mood="working" />);
    expect(container.querySelector(".face")?.getAttribute("data-mood")).toBe("working");
    expect(parseAction("")).toEqual({});
  });
});

describe("voice", () => {
  it("waits for speech, ends after a pause, and gives up on silence", () => {
    const ticks = (n: number, v: number) => Array<number>(n).fill(v);
    expect(listenState(ticks(20, 0))).toBe("wait");
    expect(listenState(ticks(60, 0))).toBe("silent");
    expect(listenState([...ticks(30, 0), 0.5, ...ticks(30, 0)])).toBe("silent");
    expect(listenState([...ticks(5, 0), ...ticks(10, 0.2), ...ticks(5, 0)])).toBe("wait");
    expect(listenState([...ticks(5, 0), ...ticks(10, 0.2), ...ticks(13, 0)])).toBe("done");
    expect(listenState(ticks(600, 0.2))).toBe("done");
  });

  it("reads replies as plain words", () => {
    expect(speakable("## Plan\n- **Open** [the docs](https://x.dev)\n- run `pnpm`\n```js\nalert(1)\n```\nSee https://a.b/c?d=1")).toBe("Plan Open the docs run pnpm (code is on screen) See a link");
  });
});
