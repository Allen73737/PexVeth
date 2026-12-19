import { useQuery, type QueryClient } from "@tanstack/react-query";
import {
  AgentDraftResponseSchema,
  AgentListResponseSchema,
  AgentMemoryListResponseSchema,
  AgentResponseSchema,
  API_PATHS,
  type Agent,
  type AgentInput,
} from "@pexveth/api-contracts";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";
import { chatKeys, createConversation } from "../chat/api";
import { useChat } from "../chat/store";

export const agentKeys = { list: ["agents"] as const, memories: (id: string) => ["agents", id, "memories"] as const };
const path = (id: string, template: string = API_PATHS.agent) => template.replace(":agentId", encodeURIComponent(id));

export const listAgents = async () => AgentListResponseSchema.parse(await sessionActions.request(API_PATHS.agents)).agents;

export async function saveAgent(id: string | null, input: AgentInput) {
  return AgentResponseSchema.parse(await sessionActions.request(id ? path(id) : API_PATHS.agents, { method: id ? "PATCH" : "POST", body: input })).agent;
}

export const deleteAgent = (id: string) => sessionActions.request<void>(path(id), { method: "DELETE" });

/** Asks the model chosen in Chat to design an agent. Nothing is saved. */
export async function draftAgent(idea: string) {
  const { modelRef, allowPaid } = useChat.getState();
  return AgentDraftResponseSchema.parse(await sessionActions.request(API_PATHS.agentDraft, { method: "POST", body: { idea, model: modelRef, allowPaid } })).draft;
}

export const listMemories = async (id: string) => AgentMemoryListResponseSchema.parse(await sessionActions.request(path(id, API_PATHS.agentMemories))).memories;
export const forgetMemory = (id: string, memoryId: string) =>
  sessionActions.request<void>(path(id, API_PATHS.agentMemory).replace(":memoryId", encodeURIComponent(memoryId)), { method: "DELETE" });

export function useAgents(enabled = true) {
  const signedIn = useSession((s) => s.status === "signed_in");
  return useQuery({ queryKey: agentKeys.list, queryFn: listAgents, enabled: signedIn && enabled, staleTime: 30_000 });
}

export async function startAgentChat(agent: Agent, queryClient: QueryClient) {
  try {
    const chat = await createConversation(undefined, undefined, undefined, agent.id);
    await queryClient.invalidateQueries({ queryKey: chatKeys.list });
    useChat.getState().setActive(chat.id);
    useLayout.getState().setActiveWorkspace("chat");
  } catch (err) {
    notify({ tone: "error", title: `Could not start a chat with ${agent.name}`, description: err instanceof Error ? err.message : String(err) });
  }
}
