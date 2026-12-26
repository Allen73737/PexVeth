import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowGraphSchema, type Workflow, type WorkflowRun } from "@pexveth/api-contracts";
import { sessionActions, useSession } from "../../stores/session";
import { TEMPLATES } from "./catalog";
import WorkflowsWorkspace from "./index";

const asked = { answer: "" };
vi.mock("../studio/review", () => ({ ask: async () => asked.answer }));

beforeEach(() => useSession.setState({ status: "signed_in" } as never));
afterEach(() => vi.restoreAllMocks());

const watcher = TEMPLATES.find((t) => t.id === "watch")!;
const saved: Workflow = { id: "wfl_1", name: "Website watcher", enabled: false, graph: watcher.graph, triggerType: "schedule", nextRunAt: null, lastRun: null, updatedAt: "2026-12-25T10:00:00Z" };
const waiting: WorkflowRun = {
  id: "wfr_1",
  workflowId: "wfl_1",
  status: "waiting",
  trigger: "manual",
  graph: watcher.graph,
  steps: [
    { nodeId: "t", status: "succeeded", output: {}, startedAt: "2026-12-25T10:00:00Z", finishedAt: "2026-12-25T10:00:00Z" },
    { nodeId: "a", status: "waiting", ask: "Send from ada@example.com to bob@example.com\nSubject: Hi\n\nHello", output: {}, startedAt: "2026-12-25T10:00:01Z" },
  ],
  resumeAt: null,
  error: null,
  startedAt: "2026-12-25T10:00:00Z",
  finishedAt: null,
};

function mock(initial: Workflow[]) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  let list = initial;
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body });
    if (url === "/v1/workflows" && method === "GET") return { workflows: list, available: true };
    if (url === "/v1/workflows" && method === "POST") {
      list = [{ ...saved, ...(init!.body as object) }];
      return { workflow: list[0] };
    }
    if (url.endsWith("/runs")) return { runs: [waiting] };
    if (url.endsWith("/run")) return { run: waiting };
    if (url.endsWith("/decide")) return { run: { ...waiting, status: "succeeded" } };
    if (url === "/v1/models") return { models: [] };
    return {};
  }) as typeof sessionActions.request);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkflowsWorkspace />
    </QueryClientProvider>,
  );
  return calls;
}

it("starts from a template, edits a step, adds and connects one, and saves the graph", async () => {
  const calls = mock([]);
  fireEvent.click((await screen.findAllByRole("button", { name: "New workflow" }))[0]!);
  const dialog = await screen.findByRole("dialog", { name: "New workflow" });
  const card = within(dialog).getByText("Website watcher").closest("li")!;
  fireEvent.click(within(card).getByRole("button", { name: "Use this" }));

  expect((screen.getByLabelText("Workflow name") as HTMLInputElement).value).toBe("Website watcher");
  fireEvent.click(screen.getByRole("button", { name: /Fetch the page, Web request/ }));
  const panel = screen.getByRole("complementary", { name: "Fetch the page settings" });
  fireEvent.change(within(panel).getByLabelText("Address"), { target: { value: "https://shop.example/tea" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Close step settings" }));

  fireEvent.click(screen.getByRole("button", { name: "Add Post to chat" }));
  const added = screen.getByRole("complementary", { name: "Post to chat settings" });
  expect(within(added).getByText("{{post_to_chat.…}}")).toBeTruthy();
  // The condition can lead to it on No, chosen from the list instead of dragging.
  fireEvent.click(screen.getByRole("button", { name: /Mentions it\?, If/ }));
  const select = screen.getByLabelText("Add a next step") as HTMLSelectElement;
  const noOption = [...select.options].find((o) => o.text === "If no: Post to chat")!;
  fireEvent.change(select, { target: { value: noOption.value } });

  fireEvent.click(screen.getByLabelText("On"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.some((c) => c.url === "/v1/workflows" && c.method === "POST")).toBe(true));
  const body = calls.find((c) => c.method === "POST")!.body as { name: string; enabled: boolean; graph: Workflow["graph"] };
  expect(body.enabled).toBe(true);
  expect(body.graph.nodes.find((n) => n.id === "a")?.config).toMatchObject({ url: "https://shop.example/tea" });
  const post = body.graph.nodes.find((n) => n.key === "post_to_chat")!;
  expect(body.graph.edges).toContainEqual({ from: "b", to: post.id, branch: "false" });
});

it("shows a run waiting for an answer and sends the approval", async () => {
  const calls = mock([saved]);
  fireEvent.click(await screen.findByRole("tab", { name: /Runs/ }));
  const ask = await screen.findByRole("alert");
  expect(ask.textContent).toContain("Subject: Hi");
  fireEvent.click(within(ask).getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/workflow-runs/wfr_1/decide", method: "POST", body: { approve: true } }));
});

it("has templates the engine accepts, with code that does what it says", () => {
  for (const t of TEMPLATES) {
    const draft = JSON.parse(JSON.stringify(t.graph)) as Workflow["graph"];
    expect(WorkflowGraphSchema.safeParse(draft).error, t.id).toBeUndefined();
  }
  const pages = TEMPLATES.find((t) => t.id === "pages")!.graph.nodes;
  const run = (key: string, data: object) => new Function("data", (pages.find((n) => n.key === key)!.config as { code: string }).code)(data) as string;
  expect(run("plain", { fetch: { body: "<style>a{}</style><h1>Tea</h1>\n<script>\nx()</script> <p>in  stock</p>" } })).toBe("Tea in stock");
  expect(run("join", { page: { results: [{ text: "One" }, { item: "u", error: "500" }] } })).toBe("One\n\nCouldn't read u: 500");
});

it("adds a repeat with its two ways on, and has a model write a step's code", async () => {
  const calls = mock([saved]);
  await screen.findByRole("button", { name: /Mentions it\?, If/ });
  fireEvent.click(screen.getByRole("button", { name: "Add Repeat for each" }));
  fireEvent.change(screen.getByLabelText("List"), { target: { value: "{{page.body.items}}" } });
  fireEvent.click(screen.getByRole("button", { name: "Close step settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Add Run code" }));
  asked.answer = "Here:\n```js\nreturn data.repeat_for_each.item;\n```";
  fireEvent.change(screen.getByLabelText("Or say what it should do"), { target: { value: "give the item" } });
  fireEvent.click(screen.getByRole("button", { name: "Write the code" }));
  await waitFor(() => expect((screen.getByLabelText("JavaScript") as HTMLTextAreaElement).value).toBe("return data.repeat_for_each.item;"));
  fireEvent.click(screen.getByRole("button", { name: /Repeat for each, Repeat for each/ }));
  const select = screen.getByLabelText("Add a next step") as HTMLSelectElement;
  fireEvent.change(select, { target: { value: [...select.options].find((o) => o.text === "Each: Run code")!.value } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
  const graph = (calls.find((c) => c.method === "PUT")!.body as { graph: Workflow["graph"] }).graph;
  const byKey = (k: string) => graph.nodes.find((n) => n.key === k)!.id;
  expect(graph.edges).toContainEqual({ from: byKey("repeat_for_each"), to: byKey("run_code"), branch: "each" });
});
