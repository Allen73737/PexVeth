import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@pexveth/api-contracts";
import { useLayout } from "../../stores/layout";
import { sessionActions, useSession } from "../../stores/session";
import ChatWorkspace from "../chat";
import { useChat } from "../chat/store";
import { toLocalInput } from "./Editor";
import AgentsWorkspace from "./index";

const at = "2026-12-19T00:00:00Z";
const agent: Agent = {
  id: "agt_1",
  name: "Chef",
  description: "Plans dinners",
  instructions: "Cook well.",
  icon: "chef",
  color: "coral",
  modelRef: "auto",
  tools: ["memory"],
  starters: ["What's for dinner?"],
  routine: null,
  createdAt: at,
  updatedAt: at,
};
const convo = { id: "cnv_1", title: "New chat", modelRef: null, pinned: false, projectId: null, agentId: "agt_1", createdAt: at, updatedAt: at };

let agents: Agent[];
let memories: { id: string; content: string; createdAt: string }[];
let draft: () => unknown;
const sent: [string, string, unknown][] = [];

beforeEach(() => {
  agents = [];
  memories = [{ id: "mem_1", content: "Hates olives", createdAt: at }];
  sent.length = 0;
  draft = () => ({ draft: { name: "Chef", description: "Plans dinners", instructions: "Cook well.", icon: "chef", color: "coral", tools: ["memory"], starters: ["What's for dinner?"] } });
  useSession.setState({ status: "signed_in" });
  useChat.setState({ activeId: null, draft: "", modelRef: "auto", allowPaid: false, streaming: null });
  useLayout.setState({ activeWorkspace: "agents" });
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") sent.push([method, url, init?.body]);
    if (url === "/v1/agents/draft") return draft();
    if (url === "/v1/agents" && method === "POST") {
      agents = [{ ...agent, ...(init!.body as object) }];
      return { agent: agents[0] };
    }
    if (url === "/v1/agents") return { agents };
    if (url === "/v1/agents/agt_1" && method === "DELETE") return void (agents = []);
    if (url === "/v1/agents/agt_1/memories/mem_1") return void (memories = []);
    if (url === "/v1/agents/agt_1/memories") return { memories };
    if (url === "/v1/models") return { models: [] };
    if (url === "/v1/conversations") return method === "POST" ? { conversation: convo } : { conversations: [convo] };
    if (url === "/v1/conversations/cnv_1") return { conversation: { ...convo, instructions: null }, messages: [] };
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof sessionActions.request);
});
afterEach(() => vi.restoreAllMocks());

const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe("making an agent", () => {
  it("drafts from one sentence, lets the user review it, then saves and starts a chat", async () => {
    show(<AgentsWorkspace />);
    fireEvent.change(await screen.findByLabelText("Describe your agent"), { target: { value: "a chef for my family" } });
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
    const dialog = await screen.findByRole("dialog", { name: "New agent" });
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("Chef");
    expect(sent).toEqual([["POST", "/v1/agents/draft", { idea: "a chef for my family", model: "auto", allowPaid: false }]]);

    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Remy" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Web pages/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create agent" }));
    fireEvent.click(await screen.findByRole("button", { name: "Chat with Remy" }));
    expect(sent[1]).toMatchObject(["POST", "/v1/agents", { name: "Remy", tools: ["memory", "fetch_url"], icon: "chef", routine: null, modelRef: "auto" }]);
    await waitFor(() => expect(useLayout.getState().activeWorkspace).toBe("chat"));
    expect(sent[2]).toEqual(["POST", "/v1/conversations", { agentId: "agt_1" }]);
    expect(useChat.getState().activeId).toBe("cnv_1");
  });

  it("keeps the idea and shows the reason when drafting fails", async () => {
    draft = () => {
      throw new Error("The provider is overloaded.");
    };
    show(<AgentsWorkspace />);
    const box = await screen.findByLabelText("Describe your agent");
    fireEvent.change(box, { target: { value: "a chef" } });
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The provider is overloaded.");
    expect((box as HTMLTextAreaElement).value).toBe("a chef");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("needs a task before a schedule can be saved", async () => {
    show(<AgentsWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Daily Planner" }));
    const dialog = await screen.findByRole("dialog", { name: "New agent" });
    const save = within(dialog).getByRole("button", { name: "Create agent" }) as HTMLButtonElement;
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Work on a schedule/ }));
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("What should it do?"), { target: { value: "Plan my day" } });
    fireEvent.change(within(dialog).getByLabelText("Next run"), { target: { value: "2030-01-02T07:30" } });
    fireEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    const body = sent[0]![2] as Agent;
    expect(body.routine).toEqual({ prompt: "Plan my day", everyHours: 24, nextAt: new Date("2030-01-02T07:30").toISOString() });
    expect(toLocalInput(body.routine!.nextAt)).toBe("2030-01-02T07:30");
  });

  it("shows what an agent remembers and forgets on request; deleting asks first", async () => {
    agents = [agent];
    show(<AgentsWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Chef" }));
    fireEvent.click(await screen.findByRole("button", { name: "Forget: Hates olives" }));
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Chef" }));
    expect(sent.map(([m]) => m)).toEqual(["DELETE"]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete agent" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Edit Chef" })).toBeNull());
  });
});

describe("an agent's chat", () => {
  it("greets as the agent, offers its starters, and hides the model and tool switches it controls", async () => {
    agents = [agent];
    useChat.setState({ activeId: "cnv_1" });
    show(<ChatWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "What's for dinner?" }));
    expect(useChat.getState().draft).toBe("What's for dinner?");
    expect(screen.getByRole("heading", { name: "Chef" })).toBeTruthy();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).placeholder).toBe("Message Chef");
    expect(screen.queryByRole("button", { name: "Tools" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Auto/ })).toBeNull();
  });
});
