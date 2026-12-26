import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionActions, useSession } from "../../stores/session";
import ChatWorkspace from "./index";
import { usePicture } from "./Picture";
import { useChat } from "./store";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const convo = { id: "cnv_1", title: "A red kite", modelRef: null, pinned: false, projectId: null, createdAt: "x", updatedAt: "x" };
const base = { modelRef: null, status: "complete", toolCalls: null, toolCallId: null, toolName: null, errorCode: null, inputTokens: null, outputTokens: null, latencyMs: null, createdAt: "x" };
const local = { id: "sdwebui:dream", name: "dream", provider: "Stable Diffusion on this PC", local: true, edits: true, shapes: true };
const cloud = { id: "cloudflare:flux", name: "FLUX.1 schnell", provider: "Cloudflare", local: false, edits: false, shapes: false };

beforeEach(() => {
  useSession.setState({ status: "signed_in" } as never);
  useChat.setState({ activeId: null, streaming: null, draft: "" });
  usePicture.setState({ on: false, maker: "", shape: "square" });
});
afterEach(() => vi.restoreAllMocks());

function mock(makers: object[], fail = false) {
  const made: Record<string, unknown>[] = [];
  let chats: object[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (url === "/v1/pictures/makers") return { makers };
    if (url === "/v1/conversations" && init?.method === "POST") {
      chats = [convo];
      return { conversation: convo };
    }
    if (url.startsWith("/v1/conversations?") || url === "/v1/conversations") return { conversations: chats };
    if (url.endsWith("/picture")) {
      // A picture always takes longer than opening the chat.
      await new Promise((r) => setTimeout(r, 30));
      if (fail) throw new Error("Cloudflare's limit is reached for now.");
      made.push(init!.body!);
      return { ok: true };
    }
    if (url === "/v1/conversations/cnv_1") {
      const messages = made.flatMap((m, i) => [
        { ...base, id: `u${i}`, role: "user", content: m.prompt },
        { ...base, id: `a${i}`, role: "assistant", content: "Here is the picture.", images: [PNG], modelRef: m.maker },
      ]);
      return { conversation: { ...convo, instructions: null }, messages };
    }
    if (url === "/v1/models") return { models: [] };
    return { agents: [], projects: [], skills: [] };
  }) as typeof sessionActions.request);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatWorkspace />
    </QueryClientProvider>,
  );
  return made;
}

it("makes a picture from the message, says what it costs, and changes it on request", async () => {
  const made = mock([local, cloud]);
  fireEvent.click(await screen.findByRole("button", { name: "Picture" }));
  expect(await screen.findByText(/Free, made on this PC/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Shape"), { target: { value: "wide" } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "A red kite" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(made).toEqual([{ prompt: "A red kite", maker: "sdwebui:dream", shape: "wide" }]));
  expect(await screen.findByRole("button", { name: "Save picture" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Change it" }));
  expect(await screen.findByAltText("Attached image 1")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Make it blue" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(made[1]).toEqual({ prompt: "Make it blue", maker: "sdwebui:dream", shape: "wide", source: PNG }));
  await waitFor(() => expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(""));

  fireEvent.change(screen.getByLabelText("Picture maker"), { target: { value: "cloudflare:flux" } });
  expect(screen.getByText(/Cloudflare, which may charge you/)).toBeTruthy();
  expect(screen.queryByLabelText("Shape")).toBeNull();
});

it("keeps the words when it fails, and says how to set up a maker when there is none", async () => {
  mock([cloud], true);
  fireEvent.click(await screen.findByRole("button", { name: "Picture" }));
  await screen.findByLabelText("Picture maker");
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "A cat" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.queryByText(/Making your picture/)).toBeNull());
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("A cat");
});

it("explains what to set up when nothing can make pictures", async () => {
  mock([]);
  fireEvent.click(await screen.findByRole("button", { name: "Picture" }));
  expect(await screen.findByText(/Nothing here can make pictures yet/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "A cat" } });
  expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
});
