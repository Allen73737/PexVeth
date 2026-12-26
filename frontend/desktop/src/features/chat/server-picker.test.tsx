import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { sessionActions } from "../../stores/session";
import { ServerPicker } from "./ServerPicker";

afterEach(() => vi.restoreAllMocks());
const server = { id: "mcp_1", name: "notes", transport: "http", command: "https://x.example", args: [], secretNames: [], enabled: true, createdAt: "", updatedAt: "" };
const asked: [string, unknown][] = [];
let enabled = true;

function show() {
  asked.length = 0;
  vi.spyOn(sessionActions, "request").mockImplementation((async (path: string, init?: { body?: unknown }) => {
    asked.push([path, init?.body]);
    if (path === "/v1/mcp-servers") return { servers: [{ ...server, enabled }], available: true };
    if (path === "/v1/mcp-offers")
      return {
        servers: [
          { id: "mcp_1", name: "notes", resources: [{ uri: "n://1", name: "today.md", description: "Today" }], prompts: [{ name: "review", title: "Review code", description: "", arguments: [{ name: "language", description: "", required: true }, { name: "tone", description: "", required: false }] }] },
          { id: "mcp_2", name: "asleep", resources: [], prompts: [], error: "It did not start" },
        ],
      };
    if (path.endsWith("/resource")) return { text: "Buy milk", shortened: false };
    return { text: "Review this Rust", shortened: false };
  }) as never);
  const on = { text: vi.fn(), prompt: vi.fn(), sent: vi.fn((e: { preventDefault: () => void }) => e.preventDefault()) };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <form onSubmit={on.sent}>
        <ServerPicker onText={on.text} onPrompt={on.prompt} />
      </form>
    </QueryClientProvider>,
  );
  return on;
}

it("adds a server's text and a filled-in prompt, and never sends the message itself", async () => {
  enabled = true;
  const on = show();
  fireEvent.click(await screen.findByRole("button", { name: "Add from an MCP server" }));
  await screen.findByText("It did not start");
  fireEvent.change(screen.getByLabelText("Find"), { target: { value: "today" } });
  expect(screen.queryByText("Review code")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /today\.md/ }));
  await waitFor(() => expect(on.text).toHaveBeenCalledWith("today.md", "Buy milk"));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add from an MCP server" }));
  fireEvent.click(await screen.findByRole("button", { name: /Review code/ }));
  const field = screen.getByLabelText("language");
  fireEvent.change(field, { target: { value: "Rust" } });
  expect((field as HTMLInputElement).form!.parentElement!.closest("form")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await waitFor(() => expect(on.prompt).toHaveBeenCalledWith("Review this Rust"));
  expect(asked.at(-1)).toEqual(["/v1/mcp-servers/mcp_1/prompt", { name: "review", arguments: { language: "Rust" } }]);
  expect(on.sent).not.toHaveBeenCalled();
});

it("stays out of the way without a server that is on", async () => {
  enabled = false;
  show();
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(screen.queryByRole("button")).toBeNull();
});
