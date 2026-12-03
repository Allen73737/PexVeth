import {
  API_PATHS,
  ConversationListResponseSchema,
  ProjectListResponseSchema,
  ProjectResponseSchema,
  type CreateProjectRequest,
  type UpdateProjectRequest,
} from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";

const path = (id: string) => API_PATHS.project.replace(":projectId", encodeURIComponent(id));

export const projectKeys = {
  list: ["projects"] as const,
  chats: (id: string) => ["projects", id, "conversations"] as const,
};

export async function listProjects() {
  return ProjectListResponseSchema.parse(await sessionActions.request(API_PATHS.projects)).projects;
}

export async function createProject(input: CreateProjectRequest) {
  return ProjectResponseSchema.parse(await sessionActions.request(API_PATHS.projects, { method: "POST", body: input })).project;
}

export async function updateProject(id: string, patch: UpdateProjectRequest) {
  return ProjectResponseSchema.parse(await sessionActions.request(path(id), { method: "PATCH", body: patch })).project;
}

export async function deleteProject(id: string) {
  await sessionActions.request<void>(path(id), { method: "DELETE" });
}

export async function listProjectConversations(id: string) {
  const url = `${API_PATHS.conversations}?projectId=${encodeURIComponent(id)}`;
  return ConversationListResponseSchema.parse(await sessionActions.request(url)).conversations;
}
