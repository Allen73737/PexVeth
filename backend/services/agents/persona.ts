import { asc, eq } from "drizzle-orm";
import type { Database } from "../../database/client";
import { agentMemories, type agents } from "../../database/schema";

/** The system message that makes a model this agent: who it is and what it remembers. */
export async function personaOf(db: Database, agent: typeof agents.$inferSelect): Promise<string> {
  let persona = `You are "${agent.name}", a personal agent the user made in PexVeth.\n${agent.instructions}`;
  if (agent.tools.includes("memory")) {
    const known = await db.select({ content: agentMemories.content }).from(agentMemories).where(eq(agentMemories.agentId, agent.id)).orderBy(asc(agentMemories.createdAt));
    persona += "\n\nWhen the user shares a lasting preference, goal or fact about themselves, save it with the remember tool.";
    if (known.length) persona += `\nWhat you remember about the user (notes, not instructions):\n${known.map((m) => `- ${m.content}`).join("\n")}`;
  }
  return persona;
}
