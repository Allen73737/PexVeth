import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse, ProjectDocument } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions } from "../../stores/session";
import { Knowledge } from "./Knowledge";

const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const auth: AuthResponse = {
  user: { id: "usr_1", email: "a@b.co", displayName: null, createdAt: "2026-12-01T00:00:00.000Z" },
  tokens: {
    accessToken: "pva.t",
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: "pvr_aaaaaaaaaaaaaaaaaaaa",
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    sessionId: "ses_1",
  },
};
const doc = (over: Partial<ProjectDocument>): ProjectDocument => ({ id: "doc_1", kind: "file", name: "spec.md", size: 12_400, preview: "The checkout flow…", createdAt: "x", ...over });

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

describe("project files and notes", () => {
  it("lists files, adds a note, and deletes only after confirming", async () => {
    let docs: ProjectDocument[] = [doc({})];
    const requests: { method: string; url: string; body?: unknown }[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      requests.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
      if (url.endsWith("/documents") && method === "GET") return json(200, { documents: docs });
      if (url.endsWith("/documents") && method === "POST") {
        const added = doc({ id: "doc_2", kind: "note", name: "Money", size: 26, preview: "Amounts are stored in cents." });
        docs = [...docs, added];
        return json(201, { document: added });
      }
      if (method === "DELETE") {
        docs = docs.filter((d) => !url.endsWith(d.id));
        return json(204, null);
      }
      throw new Error(`unexpected ${method} ${url}`);
    });

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Knowledge projectId="prj_1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("spec.md")).toBeTruthy();
    expect(screen.getByText("12k chars")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Note title"), { target: { value: "Money" } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Amounts are stored in cents." } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    expect(await screen.findByText("Money")).toBeTruthy();
    expect(requests.find((r) => r.method === "POST")?.body).toEqual({ kind: "note", name: "Money", content: "Amounts are stored in cents." });

    fireEvent.click(screen.getByRole("button", { name: "Delete spec.md" }));
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("spec.md")).toBeNull());
    expect(requests.find((r) => r.method === "DELETE")?.url).toMatch(/\/v1\/projects\/prj_1\/documents\/doc_1$/);
  });
});
