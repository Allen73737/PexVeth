import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse, McpServer } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions } from "../../stores/session";
import { toolLabel } from "../chat/ToolCards";
import ExtensionsWorkspace from "./index";
import { launchProblem, parseArgs } from "./Mcp";

const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const auth: AuthResponse = {
  user: { id: "usr_1", email: "a@b.co", displayName: null, createdAt: "2026-11-01T00:00:00.000Z" },
  tokens: {
    accessToken: "pva.t",
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: "pvr_aaaaaaaaaaaaaaaaaaaa",
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    sessionId: "ses_1",
  },
};
const server = (over: Partial<McpServer> = {}): McpServer => ({
  id: "mcp_1",
  name: "files",
  transport: "stdio",
  secretNames: [],
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\docs"],
  enabled: true,
  createdAt: "2026-12-05T00:00:00Z",
  updatedAt: "2026-12-05T00:00:00Z",
  ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
  fetchMock.mockResolvedValueOnce(json(200, auth));
  await sessionActions.signIn("a@b.co", "pw");
});
afterEach(() => vi.unstubAllGlobals());

const renderMcp = async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ExtensionsWorkspace />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("tab", { name: "MCP servers" }));
};

describe("MCP helpers", () => {
  it("parses one argument per line and catches shell characters before saving", () => {
    expect(parseArgs(" -y \n\n@scope/pkg\r\nC:\\My Docs ")).toEqual(["-y", "@scope/pkg", "C:\\My Docs"]);
    expect(launchProblem("files", "npx", ["-y"])).toBeNull();
    expect(launchProblem("Files", "npx", [])).toMatch(/lowercase/);
    expect(launchProblem("files", "", [])).toMatch(/program/);
    expect(launchProblem("files", "npx", ["a && calc"])).toMatch(/can't contain/);
    expect(toolLabel("mcp__files__read_file")).toBe("files · read_file");
    expect(toolLabel("calculate")).toBe("Calculated");
  });
});

describe("MCP servers tab", () => {
  it("explains that a shared server can't run MCP servers", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/mcp-servers")) return json(200, { servers: [], available: false });
      if (url.endsWith("/v1/skills")) return json(200, { skills: [] });
      throw new Error(`unexpected ${url}`);
    });
    await renderMcp();
    expect(await screen.findByText(/run only in the PexVeth desktop app/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add server" })).toBeNull();
  });

  it("adds a server with one argument per line, then tests it and lists its tools", async () => {
    let servers: McpServer[] = [];
    let created: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/mcp-servers") && init?.method === "POST") {
        created = JSON.parse(init.body as string);
        servers = [server()];
        return json(201, { server: servers[0] });
      }
      if (url.endsWith("/v1/mcp-servers")) return json(200, { servers, available: true });
      if (url.endsWith("/v1/mcp-servers/mcp_1/test"))
        return json(200, { ok: true, serverName: "secure-filesystem", tools: [{ name: "read_file", description: "Read a file" }, { name: "list_directory", description: "" }] });
      if (url.endsWith("/v1/skills")) return json(200, { skills: [] });
      throw new Error(`unexpected ${url}`);
    });
    await renderMcp();
    fireEvent.click((await screen.findAllByRole("button", { name: "Add server" }))[0]!);
    const form = await screen.findByRole("dialog", { name: "Add MCP server" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "files" } });
    fireEvent.change(within(form).getByLabelText("Program"), { target: { value: "npx" } });
    fireEvent.change(within(form).getByLabelText(/Arguments/), { target: { value: "-y\n@modelcontextprotocol/server-filesystem | evil" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add server" }));
    expect((await within(form).findByRole("alert")).textContent).toMatch(/can't contain/);
    expect(created).toBeNull();

    fireEvent.change(within(form).getByLabelText(/Arguments/), { target: { value: "-y\n@modelcontextprotocol/server-filesystem\nC:\\docs" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add server" }));
    await waitFor(() => expect(created).toEqual({ name: "files", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\docs"] }));

    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    expect(await screen.findByText(/Connected to secure-filesystem: 2 tools/)).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "files tools" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["read_file", "list_directory"]);
  });

  it("shows why a server failed, turns it off, and removes it after confirmation", async () => {
    let servers = [server()];
    const calls: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/mcp-servers/mcp_1/test")) return json(200, { ok: false, tools: [], error: "The MCP server exited with code 1: npm ERR! 404" });
      if (url.endsWith("/v1/mcp-servers/mcp_1") && init?.method === "PATCH") {
        calls.push(`PATCH ${init.body}`);
        servers = [server({ enabled: false })];
        return json(200, { server: servers[0] });
      }
      if (url.endsWith("/v1/mcp-servers/mcp_1") && init?.method === "DELETE") {
        calls.push("DELETE");
        servers = [];
        return json(204, null);
      }
      if (url.endsWith("/v1/mcp-servers")) return json(200, { servers, available: true });
      if (url.endsWith("/v1/skills")) return json(200, { skills: [] });
      throw new Error(`unexpected ${url}`);
    });
    await renderMcp();
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    expect(await screen.findByText(/exited with code 1: npm ERR! 404/)).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox"));
    expect(await screen.findByText("Off")).toBeTruthy();
    expect(calls).toEqual(['PATCH {"enabled":false}']);

    fireEvent.click(screen.getByRole("button", { name: "Remove files" }));
    expect(calls).toHaveLength(1);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Remove MCP server" })).getByRole("button", { name: "Remove server" }));
    expect(await screen.findByText("No MCP servers yet")).toBeTruthy();
    expect(calls).toEqual(['PATCH {"enabled":false}', "DELETE"]);
  });

  it("adds an online server with a key, and later replaces it without ever showing it", async () => {
    const bodies: Record<string, unknown>[] = [];
    let servers: McpServer[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.body && url.includes("/v1/mcp-servers")) {
        bodies.push(JSON.parse(init.body as string));
        servers = [server({ name: "docs", transport: "http", command: "https://example.com/mcp", args: [], secretNames: ["Authorization"] })];
        return json(200, { server: servers[0] });
      }
      if (url.endsWith("/v1/mcp-servers")) return json(200, { servers, available: true });
      if (url.endsWith("/v1/skills")) return json(200, { skills: [] });
      throw new Error(`unexpected ${url}`);
    });
    await renderMcp();
    fireEvent.click((await screen.findAllByRole("button", { name: "Add server" }))[0]!);
    const form = within(await screen.findByRole("dialog", { name: "Add MCP server" }));
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "docs" } });
    fireEvent.click(form.getByRole("radio", { name: "Online" }));
    fireEvent.change(form.getByLabelText("Address"), { target: { value: "http://example.com/mcp" } });
    fireEvent.click(form.getByRole("button", { name: "Add a key" }));
    expect((form.getByLabelText("Key 1 name") as HTMLInputElement).value).toBe("Authorization");
    expect((form.getByLabelText("Key 1 value") as HTMLInputElement).type).toBe("password");
    fireEvent.change(form.getByLabelText("Key 1 value"), { target: { value: "Bearer k" } });
    fireEvent.click(form.getByRole("button", { name: "Add server" }));
    expect((await form.findByRole("alert")).textContent).toMatch(/https/);
    fireEvent.change(form.getByLabelText("Address"), { target: { value: "https://example.com/mcp" } });
    fireEvent.click(form.getByRole("button", { name: "Add server" }));
    await waitFor(() => expect(bodies[0]).toEqual({ name: "docs", transport: "http", command: "https://example.com/mcp", secrets: { Authorization: "Bearer k" } }));

    fireEvent.click(await screen.findByRole("button", { name: "Edit docs" }));
    const edit = within(await screen.findByRole("dialog", { name: "Edit MCP server" }));
    expect(edit.getByText("saved")).toBeTruthy();
    fireEvent.click(edit.getByRole("button", { name: "Remove key Authorization" }));
    fireEvent.click(edit.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies[1]).toEqual({ command: "https://example.com/mcp", secrets: { Authorization: null } }));
  });
});
