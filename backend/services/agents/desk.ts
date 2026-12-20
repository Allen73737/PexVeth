import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { AGENT_NOTE_MAX_CHARS, AGENT_NOTES_MAX, AGENT_REMINDERS_MAX, type AgentNote, type AgentReminder } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { agentNotes, agentReminders, agents } from "../../database/schema";
import { ToolInputError, type ChatTool } from "../chat/tools";
import { recordDeletion } from "../sync/service";

function parse<T>(schema: z.ZodType<T>, args: Record<string, unknown>): T {
  const parsed = schema.safeParse(args);
  if (!parsed.success) throw new ToolInputError(parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return parsed.data;
}
const Title = z.string().trim().min(1).max(120);

/** An agent's notebook: documents it keeps between chats. Only the user can delete one. */
export function notebookTools(db: Database, agentId: string): ChatTool[] {
  const one = (title: string) => and(eq(agentNotes.agentId, agentId), eq(agentNotes.title, title));
  return [
    {
      definition: { name: "list_notes", description: "List the titles in your notebook.", parameters: { type: "object", properties: {} } },
      approval: false,
      describe: () => "List its notes",
      async run() {
        const rows = await db.select({ title: agentNotes.title, at: agentNotes.updatedAt }).from(agentNotes).where(eq(agentNotes.agentId, agentId)).orderBy(asc(agentNotes.title));
        return rows.map((n) => `- ${n.title} (${n.at.toISOString().slice(0, 10)})`).join("\n") || "The notebook is empty.";
      },
    },
    {
      definition: {
        name: "read_note",
        description: "Read one note from your notebook by its exact title.",
        parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
      },
      approval: false,
      describe: (a) => `Read the note “${String(a.title ?? "")}”`,
      async run(args) {
        const { title } = parse(z.object({ title: Title }), args);
        const [note] = await db.select().from(agentNotes).where(one(title));
        if (!note) throw new ToolInputError(`There is no note called "${title}". Use list_notes to see the titles.`);
        return note.content;
      },
    },
    {
      definition: {
        name: "write_note",
        description: "Save a document in your notebook: a plan, list, log, draft or research. mode append adds to the end; mode replace overwrites it, so read the note first.",
        parameters: {
          type: "object",
          properties: { title: { type: "string" }, content: { type: "string" }, mode: { type: "string", enum: ["append", "replace"] } },
          required: ["title", "content"],
        },
      },
      approval: false,
      describe: (a) => `Write the note “${String(a.title ?? "")}”`,
      async run(args) {
        const { title, content, mode } = parse(
          z.object({ title: Title, content: z.string().trim().min(1).max(AGENT_NOTE_MAX_CHARS), mode: z.enum(["append", "replace"]).default("append") }),
          args,
        );
        const [old] = await db.select().from(agentNotes).where(one(title));
        if (!old) {
          const [{ n }] = (await db.select({ n: count() }).from(agentNotes).where(eq(agentNotes.agentId, agentId))) as [{ n: number }];
          if (Number(n) >= AGENT_NOTES_MAX) throw new ToolInputError(`The notebook is full (${AGENT_NOTES_MAX} notes). Add to an existing note, or ask the user to delete one.`);
        }
        const next = old && mode === "append" ? `${old.content}\n\n${content}` : content;
        if (next.length > AGENT_NOTE_MAX_CHARS) throw new ToolInputError("That note would be too long. Start another one.");
        await db
          .insert(agentNotes)
          .values({ id: createId("agentNote"), agentId, title, content: next })
          .onConflictDoUpdate({ target: [agentNotes.agentId, agentNotes.title], set: { content: next, updatedAt: new Date() } });
        return `Saved "${title}".`;
      },
    },
  ];
}

/** One-off reminders. The desktop app delivers them, through the agent's character. */
export function reminderTool(db: Database, agentId: string): ChatTool {
  return {
    definition: {
      name: "remind_user",
      description:
        "Remind the user of something once. Give in_minutes, or at as an ISO 8601 date and time with its UTC offset (check current_time first). For something that repeats, tell the user to set a schedule in your settings.",
      parameters: {
        type: "object",
        properties: { text: { type: "string", description: "What to say, addressed to the user" }, in_minutes: { type: "number" }, at: { type: "string" } },
        required: ["text"],
      },
    },
    approval: false,
    describe: (a) => `Remind you: “${String(a.text ?? "")}”`,
    async run(args, ctx) {
      const { text, in_minutes, at } = parse(
        z.object({
          text: z.string().trim().min(1).max(300),
          in_minutes: z.coerce.number().positive().max(60 * 24 * 366).optional(),
          at: z.iso.datetime({ offset: true }).optional(),
        }),
        args,
      );
      const now = ctx.now?.() ?? new Date();
      if ((in_minutes === undefined) === (at === undefined)) throw new ToolInputError("Give either in_minutes or at.");
      const dueAt = at !== undefined ? new Date(at) : new Date(now.getTime() + (in_minutes ?? 0) * 60_000);
      if (dueAt <= now) throw new ToolInputError(`That time has passed. It is now ${now.toISOString()}.`);
      const [{ n }] = (await db.select({ n: count() }).from(agentReminders).where(eq(agentReminders.agentId, agentId))) as [{ n: number }];
      if (Number(n) >= AGENT_REMINDERS_MAX) throw new ToolInputError("There are too many reminders already. The user can remove some in Agents.");
      await db.insert(agentReminders).values({ id: createId("agentReminder"), agentId, text, dueAt });
      const local = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short" }).format(dueAt);
      return `Reminder set for ${local} (${dueAt.toISOString()}). It appears while PexVeth is open.`;
    },
  };
}

/** What the user sees and removes: notes and waiting reminders. */
export class AgentDesk {
  constructor(private readonly db: Database) {}

  async notes(agentId: string): Promise<AgentNote[]> {
    const rows = await this.db.select().from(agentNotes).where(eq(agentNotes.agentId, agentId)).orderBy(asc(agentNotes.title));
    return rows.map((n) => ({ id: n.id, title: n.title, content: n.content, updatedAt: n.updatedAt.toISOString() }));
  }

  async deleteNote(agentId: string, noteId: string, ownerId: string): Promise<void> {
    const gone = await this.db
      .delete(agentNotes)
      .where(and(eq(agentNotes.id, noteId), eq(agentNotes.agentId, agentId)))
      .returning({ id: agentNotes.id });
    if (!gone.length) throw new AppError("not_found", "Note not found");
    await recordDeletion(this.db, ownerId, "note", noteId);
  }

  async reminders(ownerId: string): Promise<AgentReminder[]> {
    const rows = await this.db
      .select({ id: agentReminders.id, agentId: agentReminders.agentId, text: agentReminders.text, dueAt: agentReminders.dueAt })
      .from(agentReminders)
      .innerJoin(agents, eq(agents.id, agentReminders.agentId))
      .where(eq(agents.ownerId, ownerId))
      .orderBy(asc(agentReminders.dueAt));
    return rows.map((r) => ({ ...r, dueAt: r.dueAt.toISOString() }));
  }

  /** Cancels it, or claims it for delivery: of two open apps only one succeeds, so it is shown once. */
  async deleteReminder(ownerId: string, id: string): Promise<void> {
    const mine = (await this.reminders(ownerId)).some((r) => r.id === id);
    const gone = mine ? await this.db.delete(agentReminders).where(eq(agentReminders.id, id)).returning({ id: agentReminders.id }) : [];
    if (!gone.length) throw new AppError("not_found", "Reminder not found");
  }
}
