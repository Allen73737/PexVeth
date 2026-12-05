import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../services/api";
import { chatKeys, streamReply } from "./api";
import { useChat } from "./store";
import { isDeclined } from "./ToolCards";

/**
 * Sends a message (or regenerates an answer) and drives the streaming state. The server stores
 * both sides of the exchange, so on completion we simply refetch the conversation.
 */
export function useReply() {
  const queryClient = useQueryClient();

  return useCallback(
    async (
      conversationId: string,
      opts: { content: string; images?: string[]; regenerateFrom?: string; editFrom?: string; toolDecisions?: { id: string; approve: boolean }[] },
    ) => {
      const chat = useChat.getState();
      if (chat.streaming) return;
      const controller = new AbortController();
      chat.startStream({
        conversationId,
        userText: opts.regenerateFrom || opts.toolDecisions ? null : opts.content,
        ...(opts.images?.length ? { userImages: opts.images } : {}),
        controller,
        ...(opts.editFrom ? { replacesFrom: opts.editFrom } : opts.regenerateFrom ? { replacesFrom: opts.regenerateFrom } : {}),
      });

      try {
        for await (const event of streamReply(
          conversationId,
          {
            content: opts.content,
            model: chat.modelRef,
            allowPaid: chat.allowPaid,
            ...(opts.regenerateFrom ? { regenerateFrom: opts.regenerateFrom } : {}),
            ...(opts.editFrom ? { editFrom: opts.editFrom } : {}),
            ...(opts.toolDecisions ? { toolDecisions: opts.toolDecisions } : {}),
            ...(opts.images?.length ? { images: opts.images } : {}),
            tools: chat.toolsEnabled || !!opts.toolDecisions,
          },
          controller.signal,
        )) {
          const s = useChat.getState();
          switch (event.type) {
            case "saved":
              s.patchStream({ userMessageId: event.userMessageId });
              break;
            case "route":
              s.patchStream({ model: event.model, modelName: event.displayName, fallback: event.reason === "fallback", text: "" });
              break;
            case "retry":
              s.patchStream({ retrying: `Retrying (attempt ${event.attempt + 1})…` });
              break;
            case "delta":
              s.appendText(event.text);
              break;
            case "error":
              s.patchStream({ error: { message: event.message, retryable: event.retryable } });
              break;
            case "context":
              s.patchStream({ sources: event.sources });
              break;
            case "tool_call":
              s.patchStream({
                tools: [
                  ...(s.streaming?.tools ?? []),
                  { id: event.id, name: event.name, arguments: event.arguments, needsApproval: event.needsApproval, state: event.needsApproval ? "waiting" : "running" },
                ],
              });
              break;
            case "tool_result":
              s.patchStream({
                tools: (s.streaming?.tools ?? []).map((t) =>
                  t.id === event.id ? { ...t, result: event.content, state: event.ok ? "done" : isDeclined(event.content) ? "declined" : "error" } : t,
                ),
              });
              break;
            default:
              break;
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          useChat.getState().patchStream({
            error: { message: err instanceof ApiError || err instanceof Error ? err.message : "Request failed", retryable: true },
          });
        }
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: chatKeys.detail(conversationId) }),
          queryClient.invalidateQueries({ queryKey: chatKeys.list }),
        ]);
        useChat.getState().endStream();
      }
    },
    [queryClient],
  );
}
