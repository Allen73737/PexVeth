import type { QueryClient } from "@tanstack/react-query";
import {
  API_PATHS,
  ChatStreamEventSchema,
  ConversationDetailSchema,
  ConversationListResponseSchema,
  ConversationResponseSchema,
  ModelListResponseSchema,
  type ChatStreamEvent,
  type ConversationReplyRequest,
  type ConversationSummary,
  type UpdateConversationRequest,
} from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";

const path = (template: string, id: string) => template.replace(":conversationId", encodeURIComponent(id));

export const chatKeys = {
  list: ["conversations"] as const,
  detail: (id: string) => ["conversations", id] as const,
  models: ["models"] as const,
};

export async function listConversations() {
  return ConversationListResponseSchema.parse(await sessionActions.request(API_PATHS.conversations)).conversations;
}

/**
 * Shows a new chat in the list at once. Asking for the list again also drops an answer still on its
 * way from before the chat existed, which would look as if the chat had been deleted and close it.
 */
export function addToList(queryClient: QueryClient, chat: ConversationSummary) {
  queryClient.setQueryData<ConversationSummary[]>(chatKeys.list, (old) => [chat, ...(old ?? [])]);
  void queryClient.invalidateQueries({ queryKey: chatKeys.list, exact: true });
}

/** Titles and message text, case-insensitive. Results carry a snippet of the first match. */
export async function searchConversations(query: string) {
  const url = `${API_PATHS.conversations}?q=${encodeURIComponent(query)}`;
  return ConversationListResponseSchema.parse(await sessionActions.request(url)).conversations;
}

export async function getConversation(id: string) {
  return ConversationDetailSchema.parse(await sessionActions.request(path(API_PATHS.conversation, id)));
}

export async function createConversation(
  modelRef?: string,
  projectId?: string,
  /** Start with an exchange that already happened, e.g. an answer kept from a comparison. */
  seed?: { user: string; assistant: string; modelRef: string },
  agentId?: string,
) {
  const payload = { ...(modelRef ? { modelRef } : {}), ...(projectId ? { projectId } : {}), ...(seed ? { seed } : {}), ...(agentId ? { agentId } : {}) };
  const body = await sessionActions.request(API_PATHS.conversations, { method: "POST", body: payload });
  return ConversationResponseSchema.parse(body).conversation;
}

export async function updateConversation(id: string, patch: UpdateConversationRequest) {
  const body = await sessionActions.request(path(API_PATHS.conversation, id), { method: "PATCH", body: patch });
  return ConversationResponseSchema.parse(body).conversation;
}

export async function deleteConversation(id: string) {
  await sessionActions.request<void>(path(API_PATHS.conversation, id), { method: "DELETE" });
}

export async function listModels() {
  return ModelListResponseSchema.parse(await sessionActions.request(API_PATHS.models)).models;
}

/** Parses an SSE body into chat events. Unknown or malformed events are skipped, never guessed at. */
export function readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatStreamEvent> {
  return readSse(body, ChatStreamEventSchema);
}

/** Parses an SSE body into events validated by `schema`. Unknown or malformed events are skipped. */
export async function* readSse<T>(body: ReadableStream<Uint8Array>, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(l.startsWith("data: ") ? 6 : 5))
          .join("\n");
        if (!data) continue;
        try {
          const parsed = schema.safeParse(JSON.parse(data));
          if (parsed.success) yield parsed.data;
        } catch {
          // ignore malformed event
        }
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

export async function* streamReply(id: string, request: ConversationReplyRequest, signal: AbortSignal) {
  const res = await sessionActions.fetchStream(path(API_PATHS.conversationReply, id), request, signal);
  if (!res.body) throw new Error("The service returned an empty response.");
  yield* readEvents(res.body);
}

/** Copy the chat up to `fromMessageId` into a new chat; the original is untouched. */
export async function branchConversation(id: string, fromMessageId: string) {
  const body = await sessionActions.request(path(API_PATHS.conversationBranch, id), { method: "POST", body: { fromMessageId } });
  return ConversationResponseSchema.parse(body).conversation;
}

/** Renames a folder, or with `to: null` takes its chats out of it. */
export const renameFolder = (from: string, to: string | null) => sessionActions.request<void>(API_PATHS.conversationFolders, { method: "POST", body: { from, to } });
