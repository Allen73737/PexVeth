import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { AuthResponse, ConversationDetail, ModelSummary } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions, useSession } from "../../stores/session";
import ChatWorkspace from "./index";
import { Markdown, splitBlocks } from "./Markdown";
import { costLabel } from "./ModelPicker";
import { useChat } from "./store";

const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function sseResponse(events: object[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const e of events) c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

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

const models: ModelSummary[] = [
  {
    ref: "groq:llama",
    provider: "groq",
    providerName: "Groq",
    locality: "cloud",
    providerModelId: "llama",
    displayName: "Llama",
    capabilities: ["chat"],
    contextWindow: 131072,
    freeTier: true,
    pricing: null,
  },
  {
    ref: "openrouter:pricey",
    provider: "openrouter",
    providerName: "OpenRouter",
    locality: "cloud",
    providerModelId: "pricey",
    displayName: "Pricey",
    capabilities: ["chat"],
    contextWindow: null,
    freeTier: false,
    pricing: { inputPerMTok: 3, outputPerMTok: 15 },
  },
];

let fetchMock: ReturnType<typeof vi.fn>;
const renderChat = (ui: ReactElement = <ChatWorkspace />) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
  useChat.setState({ activeId: null, modelRef: "auto", allowPaid: false, streaming: null });
});
afterEach(() => vi.unstubAllGlobals());

async function signIn() {
  fetchMock.mockResolvedValueOnce(json(200, auth));
  await sessionActions.signIn("a@b.co", "pw");
}

describe("Markdown", () => {
  it("splits fenced code (including unterminated fences while streaming), lists and headings", () => {
    const blocks = splitBlocks("# Title\n\nSome text\n\n- a\n- b\n\n```ts\nconst x = 1;\n```\n\n```py\nprint(1)");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "para", "list", "code", "code"]);
    expect(blocks[4]).toMatchObject({ kind: "code", lang: "py", code: "print(1)" });
  });

  it("renders model output as text, never as HTML", () => {
    const { container } = render(<Markdown text={'<img src=x onerror="alert(1)"> **bold** [x](javascript:alert(1))'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("a")).toBeNull();
  });

  it("only links http(s) URLs", () => {
    const { container } = render(<Markdown text="[docs](https://example.com/a)" />);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a");
    expect(container.querySelector("a")?.getAttribute("rel")).toContain("noopener");
  });
});

describe("costLabel", () => {
  it("labels local, free and paid models", () => {
    expect(costLabel({ locality: "local", freeTier: true })).toBe("Local");
    expect(costLabel({ locality: "cloud", freeTier: true })).toBe("Free");
    expect(costLabel({ locality: "cloud", freeTier: false })).toBe("Paid");
  });
});

describe("Chat workspace", () => {
  it("asks signed-out users to sign in instead of showing a dead composer", () => {
    useSession.setState({ status: "signed_out" });
    renderChat();
    expect(screen.getByText("Sign in to start chatting")).toBeTruthy();
    expect(screen.queryByLabelText("Message")).toBeNull();
  });

  it("creates a conversation on first send, streams the answer, and shows the stored result", async () => {
    await signIn();
    const stored: ConversationDetail = {
      conversation: { id: "cnv_1", title: "Hello", modelRef: "groq:llama", pinned: false, projectId: null, createdAt: "2026-11-30T00:00:00Z", updatedAt: "2026-11-30T00:00:00Z", instructions: null },
      messages: [
        { id: "msg_u", toolCalls: null, images: null, toolCallId: null, toolName: null, role: "user", content: "Hello", modelRef: null, status: "complete", errorCode: null, inputTokens: null, outputTokens: null, latencyMs: null, createdAt: "2026-11-30T00:00:00Z" },
        { id: "msg_a", toolCalls: null, images: null, toolCallId: null, toolName: null, role: "assistant", content: "Hi **there**", modelRef: "groq:llama", status: "complete", errorCode: null, inputTokens: 3, outputTokens: 4, latencyMs: 1200, createdAt: "2026-11-30T00:00:01Z" },
      ],
    };
    let replyBody: Record<string, unknown> | null = null;
    let created = false;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/conversations") && init?.method === "POST") {
        created = true;
        return json(201, { conversation: stored.conversation });
      }
      if (url.endsWith("/v1/conversations")) return json(200, { conversations: created ? [stored.conversation] : [] });
      if (url.endsWith("/v1/models")) return json(200, { models });
      if (url.endsWith("/reply")) {
        replyBody = JSON.parse(init?.body as string);
        return sseResponse([
          { type: "saved", userMessageId: "msg_u", assistantMessageId: "msg_a" },
          { type: "route", model: "groq:llama", provider: "groq", displayName: "Llama", attempt: 1, reason: "selected" },
          { type: "delta", text: "Hi " },
          { type: "delta", text: "**there**" },
          { type: "done", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 4, source: "provider_reported" }, latencyMs: 1200 },
        ]);
      }
      if (url.endsWith("/v1/conversations/cnv_1")) {
        // Like the real server: the answer is stored only once streaming has finished.
        const finished = replyBody !== null;
        return json(200, finished ? stored : { ...stored, messages: [] });
      }
      throw new Error(`unexpected ${url}`);
    });

    renderChat();
    const box = await screen.findByLabelText("Message");
    fireEvent.change(box, { target: { value: "Hello" } });
    fireEvent.keyDown(box, { key: "Enter" });

    const answer = await screen.findByText("there");
    expect(answer.tagName).toBe("STRONG");
    expect(replyBody).toMatchObject({ content: "Hello", model: "auto", allowPaid: false });
    expect(await screen.findByText("4 tokens · 1.2s")).toBeTruthy();
    expect(useChat.getState().activeId).toBe("cnv_1");
    expect(useChat.getState().streaming).toBeNull();
  });

  it("shows provider errors from the stream instead of a blank answer", async () => {
    await signIn();
    useChat.setState({ activeId: "cnv_2" });
    let replied = false;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/conversations")) return json(200, { conversations: [{ id: "cnv_2", title: "T", modelRef: null, pinned: false, createdAt: "x", updatedAt: "x" }] });
      if (url.endsWith("/v1/models")) return json(200, { models });
      if (url.endsWith("/reply")) {
        replied = true;
        // Keep the stream open-ended: error event, then close.
        return sseResponse([{ type: "error", code: "rate_limited", message: "The provider is rate limiting requests. Try again shortly.", retryable: true }]);
      }
      if (url.endsWith("/v1/conversations/cnv_2")) {
        return json(200, {
          conversation: { id: "cnv_2", title: "T", modelRef: null, pinned: false, createdAt: "x", updatedAt: "x", instructions: null },
          messages: replied
            ? [
                { id: "u", role: "user", content: "hey", modelRef: null, status: "complete", errorCode: null, inputTokens: null, outputTokens: null, latencyMs: null, createdAt: "x" },
                { id: "a", role: "assistant", content: "", modelRef: null, status: "error", errorCode: "rate_limited", inputTokens: null, outputTokens: null, latencyMs: 5, createdAt: "y" },
              ]
            : [],
        });
      }
      throw new Error(`unexpected ${url}`);
    });

    renderChat();
    const box = await screen.findByLabelText("Message");
    fireEvent.change(box, { target: { value: "hey" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText(/This answer failed \(rate limited\)/)).toBeTruthy();
  });

  it("keeps paid models disabled until the user allows them", async () => {
    await signIn();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/conversations")) return json(200, { conversations: [] });
      if (url.endsWith("/v1/models")) return json(200, { models });
      throw new Error(`unexpected ${url}`);
    });
    renderChat();
    fireEvent.click(await screen.findByRole("button", { name: /Auto/ }));
    const panel = await screen.findByRole("dialog", { name: "Choose a model" });
    const paid = await within(panel).findByRole("option", { name: /Pricey/ });
    expect(paid.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(paid);
    expect(useChat.getState().modelRef).toBe("auto");

    fireEvent.click(within(panel).getByLabelText(/Allow paid models/));
    fireEvent.click(within(panel).getByRole("option", { name: /Pricey/ }));
    expect(useChat.getState().modelRef).toBe("openrouter:pricey");
  });
});
