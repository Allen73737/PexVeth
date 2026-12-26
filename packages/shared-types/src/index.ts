/**
 * Platform-neutral types shared by every PexVeth client and the backend.
 * No runtime code, no DOM or Node APIs.
 */

/** Nominal typing helper: `Brand<string, "UserId">` is not assignable from plain string. */
export type Brand<T, B extends string> = T & { readonly __brand: B };

export type UserId = Brand<string, "UserId">;
export type ProjectId = Brand<string, "ProjectId">;
export type ConversationId = Brand<string, "ConversationId">;
export type MessageId = Brand<string, "MessageId">;
export type RequestId = Brand<string, "RequestId">;
export type ApiKeyId = Brand<string, "ApiKeyId">;

/** Known id prefixes. Keep in sync with docs/DATABASE_SCHEMA.md. */
export const ID_PREFIXES = {
  user: "usr",
  session: "ses",
  device: "dev",
  audit: "aud",
  project: "prj",
  conversation: "cnv",
  message: "msg",
  request: "req",
  apiKey: "key",
  task: "tsk",
  agentSession: "ags",
  skill: "skl",
  document: "doc",
  modelAlias: "mal",
  mcpServer: "mcp",
  agent: "agt",
  agentMemory: "mem",
  userMemory: "umm",
  agentNote: "nte",
  agentReminder: "rem",
  connection: "con",
  syncCmd: "scm",
  pairCode: "prc",
  workflow: "wfl",
  workflowRun: "wfr",
  knowledgeFolder: "kfd",
  knowledgeChunk: "kch",
  recovery: "rcv",
  labSet: "lbs",
  labRun: "lbr",
  meeting: "mtg",
} as const;
export type IdKind = keyof typeof ID_PREFIXES;

export type Result<T, E = Error> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type ClientPlatform = "windows" | "android" | "web";

export type ThemePreference = "dark" | "light" | "system";

/** Top-level areas of the desktop application. */
export type WorkspaceId =
  | "chat"
  | "studio"
  | "api"
  | "projects"
  | "agents"
  | "workflows"
  | "knowledge"
  | "extensions"
  | "integrations"
  | "settings";

/** ISO-8601 UTC timestamp string. */
export type IsoTimestamp = Brand<string, "IsoTimestamp">;
