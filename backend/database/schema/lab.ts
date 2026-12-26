import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { LabAnswer, LabCase } from "@pexveth/api-contracts";
import { users } from "./identity";

/** The user's own test prompts with how to mark each answer (D-046). */
export const labSets = pgTable(
  "lab_sets",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    instructions: text("instructions").notNull().default(""),
    cases: jsonb("cases").$type<LabCase[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("lab_sets_owner_idx").on(t.ownerId)],
);

/** One run of a test on several models, with every answer and its mark. */
export const labRuns = pgTable(
  "lab_runs",
  {
    id: text("id").primaryKey(),
    setId: text("set_id")
      .notNull()
      .references(() => labSets.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "done", "stopped"] }).notNull(),
    models: jsonb("models").$type<string[]>().notNull(),
    judge: text("judge"),
    tries: integer("tries").notNull().default(1),
    cases: jsonb("cases").$type<LabCase[]>().notNull(),
    answers: jsonb("answers").$type<LabAnswer[]>().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("lab_runs_set_idx").on(t.setId, t.startedAt.desc())],
);
