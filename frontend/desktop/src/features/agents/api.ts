import { useQuery, type QueryClient } from "@tanstack/react-query";
import {
  AgentDraftResponseSchema,
  AgentListResponseSchema,
  AgentMemoryListResponseSchema,
  AgentNoteListResponseSchema,
  AgentReminderListResponseSchema,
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

export const agentKeys = { list: ["agents"] as const, memories: (id: string) => ["agents", id, "memories"] as const, notes: (id: string) => ["agents", id, "notes"] as const, reminders: ["agent-reminders"] as const };
const path = (id: string, template: string = API_PATHS.agent) => template.replace(":agentId", encodeURIComponent(id));

export const listAgents = async () => AgentListResponseSchema.parse(await sessionActions.request(API_PATHS.agents)).agents;

export async function saveAgent(id: string | null, input: AgentInput) {
  return AgentResponseSchema.parse(await sessionActions.request(id ? path(id) : API_PATHS.agents, { method: id ? "PATCH" : "POST", body: input })).agent;
}

export const deleteAgent = (id: string) => sessionActions.request<void>(path(id), { method: "DELETE" });

/** Asks the model chosen in Chat to design an agent, or to change `current`. Nothing is saved. */
export async function draftAgent(idea: string, current?: AgentInput) {
  const { modelRef, allowPaid } = useChat.getState();
  return AgentDraftResponseSchema.parse(await sessionActions.request(API_PATHS.agentDraft, { method: "POST", body: { idea, ...(current ? { current } : {}), model: modelRef, allowPaid } })).draft;
}

export const listMemories = async (id: string) => AgentMemoryListResponseSchema.parse(await sessionActions.request(path(id, API_PATHS.agentMemories))).memories;
export const forgetMemory = (id: string, memoryId: string) =>
  sessionActions.request<void>(path(id, API_PATHS.agentMemory).replace(":memoryId", encodeURIComponent(memoryId)), { method: "DELETE" });

export const listNotes = async (id: string) => AgentNoteListResponseSchema.parse(await sessionActions.request(path(id, API_PATHS.agentNotes))).notes;
export const deleteNote = (id: string, noteId: string) =>
  sessionActions.request<void>(path(id, API_PATHS.agentNote).replace(":noteId", encodeURIComponent(noteId)), { method: "DELETE" });

export const listReminders = async () => AgentReminderListResponseSchema.parse(await sessionActions.request(API_PATHS.agentReminders)).reminders;
/** Cancels a reminder, or claims it for showing. */
export const dropReminder = (id: string) => sessionActions.request<void>(API_PATHS.agentReminder.replace(":reminderId", encodeURIComponent(id)), { method: "DELETE" });

export function useAgents(enabled = true) {
  const signedIn = useSession((s) => s.status === "signed_in");
  return useQuery({ queryKey: agentKeys.list, queryFn: listAgents, enabled: signedIn && enabled, staleTime: 30_000 });
}

/** Opens a new chat with the agent. Returns its id, or null if that failed. */
export async function startAgentChat(agent: Agent, queryClient: QueryClient): Promise<string | null> {
  try {
    const chat = await createConversation(undefined, undefined, undefined, agent.id);
    await queryClient.invalidateQueries({ queryKey: chatKeys.list });
    useChat.getState().setActive(chat.id);
    useLayout.getState().setActiveWorkspace("chat");
    return chat.id;
  } catch (err) {
    notify({ tone: "error", title: `Could not start a chat with ${agent.name}`, description: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
