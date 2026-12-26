import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { COMPUTER_TOOL } from "@pexveth/api-contracts";
import { ApiError } from "../../services/api";
import { isNative } from "../../services/native";
import { carryOut, stopComputer, useDesktop, type Decision } from "../agents/desktop";
import { chatKeys, streamReply } from "./api";
import { useChat } from "./store";
import { isDeclined } from "./ToolCards";

interface ReplyOptions {
  content: string;
  images?: string[];
  regenerateFrom?: string;
  editFrom?: string;
  toolDecisions?: Decision[];
}

/** Most steps an agent may take on the PC for one message. */
const MAX_COMPUTER_STEPS = 60;

/**
 * Sends a message (or regenerates an answer) and drives the streaming state. The server stores
 * both sides of the exchange, so on completion we simply refetch the conversation.
 */
export function useReply() {
  const queryClient = useQueryClient();

  return useCallback(
    async (conversationId: string, first: ReplyOptions) => {
      /** One request. Returns the follow-up when the agent's next move is on the PC. */
      const send = async (opts: ReplyOptions): Promise<ReplyOptions | null> => {
        const chat = useChat.getState();
        if (chat.streaming) return null;
        let next: ReplyOptions | null = null;
        const controller = new AbortController();
        // Stop also interrupts a step that is already running on the PC.
        controller.signal.addEventListener("abort", () => void (useDesktop.getState().controlling && stopComputer()));
        chat.startStream({
          conversationId,
          userText: opts.regenerateFrom || opts.toolDecisions ? null : opts.content,
          ...(opts.images?.length ? { userImages: opts.images } : {}),
          controller,
          ...(opts.editFrom ? { replacesFrom: opts.editFrom } : opts.regenerateFrom ? { replacesFrom: opts.regenerateFrom } : {}),
        });

        try {
          const toolDecisions = opts.toolDecisions && (await carryOut(opts.toolDecisions, conversationId, queryClient));
          for await (const event of streamReply(
            conversationId,
            {
              content: opts.content,
              model: chat.modelRef,
              allowPaid: chat.allowPaid,
              ...(opts.regenerateFrom ? { regenerateFrom: opts.regenerateFrom } : {}),
              ...(opts.editFrom ? { editFrom: opts.editFrom } : {}),
              ...(toolDecisions ? { toolDecisions } : {}),
              computer: isNative(),
              ...(opts.images?.length ? { images: opts.images } : {}),
              tools: chat.toolsEnabled || !!opts.toolDecisions,
              research: (chat.researchEnabled || chat.deepResearchEnabled) && !opts.toolDecisions,
              deepResearch: chat.deepResearchEnabled && !opts.toolDecisions,
              verify: chat.verifyEnabled && !opts.toolDecisions,
              useMemory: chat.useMemory,
              ...(chat.reasoningEffort ? { reasoningEffort: chat.reasoningEffort } : {}),
            },
            controller.signal,
          )) {
            const s = useChat.getState();
            switch (event.type) {
              case "saved":
                s.patchStream({ userMessageId: event.userMessageId });
                break;
              case "route":
                s.patchStream({ model: event.model, modelName: event.displayName, fallback: event.reason === "fallback", text: "", reasoning: "" });
                break;
              case "retry":
                s.patchStream({ retrying: `Retrying (attempt ${event.attempt + 1})…` });
                break;
              case "reasoning":
                if (s.streaming?.researching) s.patchStream({ researching: null });
                s.appendReasoning(event.text);
                break;
              case "delta":
                if (s.streaming?.researching) s.patchStream({ researching: null });
                s.appendText(event.text);
                break;
              case "error":
                s.patchStream({ error: { message: event.message, retryable: event.retryable } });
                break;
              case "research":
                s.patchStream({ researching: event.step });
                break;
              case "citations":
                s.patchStream({ citations: event.citations });
                break;
              case "context":
                s.patchStream({ sources: event.sources });
                break;
              case "tool_call":
                s.patchStream({
                  tools: [
                    ...(s.streaming?.tools ?? []),
                    { id: event.id, name: event.name, arguments: event.arguments, needsApproval: event.needsApproval, summary: event.summary, state: event.needsApproval ? "waiting" : "running" },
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
              case "tool_approval":
                // The permission for these is native and already covers the next step.
                if (isNative() && event.calls.every((c) => c.name === COMPUTER_TOOL)) {
                  next = { content: "", toolDecisions: event.calls.map((c) => ({ id: c.id, approve: true, call: c })) };
                }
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
          // Not waited for: until the stream ends, nothing can be sent in any chat.
          void queryClient.invalidateQueries({ queryKey: chatKeys.list, exact: true });
          await queryClient.invalidateQueries({ queryKey: chatKeys.detail(conversationId) });
          useChat.getState().endStream();
        }
        return controller.signal.aborted ? null : next;
      };

      let todo: ReplyOptions | null = first;
      for (let step = 0; todo && step <= MAX_COMPUTER_STEPS; step++) todo = await send(todo);
    },
    [queryClient],
  );
}
