import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse, ConversationDetail } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions } from "../../stores/session";
import ChatWorkspace from "./index";
import { readImage } from "./images";
import { useChat } from "./store";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sse = (events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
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
const PNG_BYTES = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
const base = { modelRef: null, status: "complete" as const, toolCalls: null, toolCallId: null, toolName: null, errorCode: null, inputTokens: null, outputTokens: null, latencyMs: null };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
  useChat.setState({ activeId: null, streaming: null, draft: "" });
  fetchMock.mockResolvedValueOnce(json(200, auth));
  await sessionActions.signIn("a@b.co", "pw");
});
afterEach(() => vi.unstubAllGlobals());

const renderChat = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatWorkspace />
    </QueryClientProvider>,
  );

describe("images", () => {
  it("reads supported images and refuses others", async () => {
    expect(await readImage(new File([PNG_BYTES], "dot.png", { type: "image/png" }))).toMatch(/^data:image\/png;base64,iVBOR/);
    await expect(readImage(new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow(/PNG, JPEG, WebP or GIF/);
    await expect(readImage(new File(["hi"], "a.txt", { type: "text/plain" }))).rejects.toThrow();
  });

  it("pastes an image into the message box, previews it, and sends it with the message", async () => {
    let replyBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/models")) return json(200, { models: [] });
      if (url.endsWith("/v1/conversations") && init?.method === "POST") {
        return json(201, { conversation: { id: "cnv_1", title: "New chat", modelRef: null, pinned: false, projectId: null, createdAt: "x", updatedAt: "x" } });
      }
      if (url.endsWith("/v1/conversations")) return json(200, { conversations: [] });
      if (url.endsWith("/reply")) {
        replyBody = JSON.parse(init!.body as string);
        return sse([{ type: "saved", userMessageId: "msg_u", assistantMessageId: "msg_a" }]);
      }
      if (url.endsWith("/v1/conversations/cnv_1")) return json(200, { conversation: { id: "cnv_1", title: "x", modelRef: null, pinned: false, projectId: null, createdAt: "x", updatedAt: "x", instructions: null }, messages: [] });
      throw new Error(`unexpected ${url}`);
    });
    renderChat();
    const box = await screen.findByLabelText("Message");
    fireEvent.paste(box, { clipboardData: { files: [new File([PNG_BYTES], "dot.png", { type: "image/png" })] } });
    expect(await screen.findByAltText("Attached image 1")).toBeTruthy();
    fireEvent.change(box, { target: { value: "What is this?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(replyBody).not.toBeNull());
    expect(replyBody).toMatchObject({ content: "What is this?", images: [expect.stringMatching(/^data:image\/png;base64,/)] });
  });
});

describe("branching", () => {
  it("branches from an answer into a new chat and opens it", async () => {
    const detail: ConversationDetail = {
      conversation: { id: "cnv_1", title: "Plan", modelRef: null, pinned: false, projectId: null, createdAt: "x", updatedAt: "x", instructions: null },
      messages: [
        { ...base, id: "msg_u", role: "user", content: "Plan a trip", images: null, createdAt: "2026-12-05T00:00:00Z" },
        { ...base, id: "msg_a", role: "assistant", content: "Here is a plan.", images: null, createdAt: "2026-12-05T00:00:01Z" },
      ],
    };
    let branchBody: Record<string, unknown> | null = null;
    const branch = { ...detail.conversation, id: "cnv_2", title: "Plan (branch)" };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/models")) return json(200, { models: [] });
      if (url.endsWith("/branch")) {
        branchBody = JSON.parse(init!.body as string);
        return json(201, { conversation: { id: "cnv_2", title: "Plan (branch)", modelRef: null, pinned: false, projectId: null, createdAt: "x", updatedAt: "x" } });
      }
      // Like the server, the list includes the branch once it exists.
      if (url.endsWith("/v1/conversations")) return json(200, { conversations: branchBody ? [branch, detail.conversation] : [detail.conversation] });
      if (url.endsWith("/v1/conversations/cnv_1")) return json(200, detail);
      if (url.endsWith("/v1/conversations/cnv_2")) return json(200, { ...detail, conversation: { ...detail.conversation, id: "cnv_2", title: "Plan (branch)" } });
      throw new Error(`unexpected ${url}`);
    });
    useChat.setState({ activeId: "cnv_1" });
    renderChat();
    fireEvent.click(await screen.findByRole("button", { name: /Branch/ }));
    await waitFor(() => expect(useChat.getState().activeId).toBe("cnv_2"));
    expect(branchBody).toEqual({ fromMessageId: "msg_a" });
  });
});
