import {
  API_PATHS,
  WorkflowHookSchema,
  WorkflowListResponseSchema,
  WorkflowResponseSchema as One,
  WorkflowRunListResponseSchema,
  WorkflowRunResponseSchema as Run,
  type SaveWorkflowRequest,
} from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";

const path = (p: string, params: Record<string, string>) => Object.entries(params).reduce((s, [k, v]) => s.replace(`:${k}`, encodeURIComponent(v)), p);

export const workflowKeys = {
  list: ["workflows"] as const,
  runs: (id: string) => ["workflows", id, "runs"] as const,
};

export const workflowApi = {
  list: async () => WorkflowListResponseSchema.parse(await sessionActions.request(API_PATHS.workflows)),
  create: async (body: SaveWorkflowRequest) => One.parse(await sessionActions.request(API_PATHS.workflows, { method: "POST", body })).workflow,
  update: async (id: string, body: SaveWorkflowRequest) => One.parse(await sessionActions.request(path(API_PATHS.workflow, { workflowId: id }), { method: "PUT", body })).workflow,
  remove: (id: string) => sessionActions.request<void>(path(API_PATHS.workflow, { workflowId: id }), { method: "DELETE" }),
  run: async (id: string, input: Record<string, unknown> = {}) => Run.parse(await sessionActions.request(path(API_PATHS.workflowRunNow, { workflowId: id }), { method: "POST", body: { input } })).run,
  hook: async (id: string, renew = false) =>
    WorkflowHookSchema.parse(await sessionActions.request(`${path(API_PATHS.workflowHook, { workflowId: id })}${renew ? "?renew=1" : ""}`, { method: "POST" })).url,
  runs: async (id: string) => WorkflowRunListResponseSchema.parse(await sessionActions.request(path(API_PATHS.workflowRuns, { workflowId: id }))).runs,
  decide: async (runId: string, approve: boolean) => Run.parse(await sessionActions.request(path(API_PATHS.workflowRunDecide, { runId }), { method: "POST", body: { approve } })).run,
  cancel: async (runId: string) => Run.parse(await sessionActions.request(path(API_PATHS.workflowRunCancel, { runId }), { method: "POST" })).run,
};
