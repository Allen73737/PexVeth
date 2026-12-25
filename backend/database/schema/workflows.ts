import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { WorkflowGraph, WorkflowStep } from "@pexveth/api-contracts";
import { users } from "./identity";

/** An automation: a trigger and steps joined on a canvas (D-032). HTTP header values in the graph are sealed. */
export const workflows = pgTable(
  "workflows",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    graph: jsonb("graph").$type<WorkflowGraph>().notNull(),
    /** Webhook trigger: sha256 of the secret token for lookup, and the token sealed so it can be shown again. */
    hookDigest: text("hook_digest"),
    hookSealed: text("hook_sealed"),
    /** Schedule trigger: when it next runs. */
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    /** Email trigger: the newest message already handled, per account, and when the inbox was last checked. */
    triggerState: jsonb("trigger_state").$type<{ lastUid?: number; checkedAt?: string }>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("workflows_owner_idx").on(t.ownerId), uniqueIndex("workflows_hook_uq").on(t.hookDigest), index("workflows_next_run_idx").on(t.nextRunAt)],
);

/** One run of a workflow, step by step. A run waiting for approval or a timer keeps its place here. */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "waiting", "succeeded", "failed", "cancelled"] }).notNull(),
    trigger: text("trigger", { enum: ["manual", "schedule", "webhook", "email"] }).notNull(),
    /** The graph as it was when the run started, so editing the workflow doesn't change a run in progress. */
    graph: jsonb("graph").$type<WorkflowGraph>().notNull(),
    steps: jsonb("steps").$type<WorkflowStep[]>().notNull(),
    /** Set while waiting on a timer (wait step). */
    resumeAt: timestamp("resume_at", { withTimezone: true }),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("workflow_runs_workflow_idx").on(t.workflowId, t.startedAt.desc()), index("workflow_runs_resume_idx").on(t.status, t.resumeAt)],
);
