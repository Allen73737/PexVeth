import { z } from "zod";
import { ProviderError } from "@pexveth/provider-contracts";
import { createId } from "@pexveth/shared-utils";
import { USER_FACING } from "../../api/chat-stream";
import type { Database } from "../../database/client";
import type { agents } from "../../database/schema";
import type { ChatRouter } from "../../providers/router";
import { ToolInputError, type ChatTool } from "../chat/tools";
import { personaOf } from "./persona";

type AgentRow = typeof agents.$inferSelect;
const TIMEOUT_MS = 120_000;

async function consultTeammate(
  db: Database,
  mate: AgentRow,
  message: string,
  router: ChatRouter,
  allowPaid: boolean,
  parentSignal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let text = "";
  try {
    for await (const event of router.stream({
      // Naming a model counts as consent to its price. The user didn't pick this teammate, so `chain` drops that.
      model: mate.modelRef,
      ...(mate.modelRef === "auto" ? {} : { chain: [mate.modelRef] }),
      allowPaid,
      allowFallback: true,
      messages: [
        { role: "system", content: `${await personaOf(db, mate)}\n\nAnother of the user's agents is asking you. You have no tools now; answer directly and completely.` },
        { role: "user", content: message },
      ],
      requestId: createId("request"),
      signal: parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout,
    })) {
      // A fallback model starts its answer again from nothing.
      if (event.type === "route") text = "";
      else if (event.type === "delta") text += event.text;
    }
  } catch (err) {
    if (err instanceof ProviderError) throw new ToolInputError(`${mate.name} could not answer: ${USER_FACING[err.kind] ?? err.message}`);
    throw err;
  }
  if (!text.trim()) throw new ToolInputError(`${mate.name} gave no answer.`);
  return text.trim();
}

/**
 * Lets one agent put a question to another of the user's agents. The teammate answers once, as
 * itself and from its own memory, with no tools: so agents can't call each other in circles, and
 * nothing reaches outside PexVeth without the usual approval.
 */
export function teamTool(db: Database, team: AgentRow[], router: ChatRouter, allowPaid: boolean): ChatTool {
  const about = (a: AgentRow) => `- ${a.name}: ${(a.description || a.instructions).replace(/\s+/g, " ").slice(0, 160)}`;
  return {
    definition: {
      name: "ask_teammate",
      description: `Ask one of the user's other agents for its expertise. It sees only your message, so include everything it needs. It can think and write, but not use tools.\nTeammates:\n${team.slice(0, 30).map(about).join("\n")}`,
      parameters: { type: "object", properties: { name: { type: "string" }, message: { type: "string" } }, required: ["name", "message"] },
    },
    approval: false,
    describe: (a) => `Ask ${String(a.name ?? "a teammate")}: ${String(a.message ?? "")}`,
    async run(args, ctx) {
      const parsed = z.object({ name: z.string(), message: z.string().trim().min(1).max(20_000) }).safeParse(args);
      if (!parsed.success) throw new ToolInputError("Give a teammate's name and a message.");
      const mate = team.find((a) => a.name.toLowerCase() === parsed.data.name.trim().toLowerCase());
      if (!mate) throw new ToolInputError(`There is no teammate called "${parsed.data.name}". They are: ${team.map((a) => a.name).join(", ")}.`);
      const answer = await consultTeammate(db, mate, parsed.data.message, router, allowPaid, ctx.signal);
      return `${mate.name} says:\n${answer}`;
    },
  };
}

/**
 * Parallel swarm delegation: runs up to 6 teammate tasks concurrently and returns every result
 * with timing so a Team Lead can fan out research, critiques, or sub-tasks in one step.
 */
export function delegateTeamTool(db: Database, team: AgentRow[], router: ChatRouter, allowPaid: boolean): ChatTool {
  const about = (a: AgentRow) => `- ${a.name}: ${(a.description || a.instructions).replace(/\s+/g, " ").slice(0, 140)}`;
  return {
    definition: {
      name: "delegate_team",
      description: `Run up to 6 teammate tasks in parallel and collect all answers at once. Each teammate sees only the message you send it.\nTeammates:\n${team.slice(0, 30).map(about).join("\n")}`,
      parameters: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            minItems: 1,
            maxItems: 6,
            items: {
              type: "object",
              properties: { name: { type: "string" }, message: { type: "string" } },
              required: ["name", "message"],
            },
          },
        },
        required: ["tasks"],
      },
    },
    approval: false,
    describe: (a) => {
      const list = Array.isArray(a.tasks) ? a.tasks.map((t) => String((t as { name?: unknown })?.name ?? "")).filter(Boolean) : [];
      return list.length ? `Delegate in parallel to ${list.join(", ")}` : "Delegate tasks to the team";
    },
    async run(args, ctx) {
      const parsed = z
        .object({
          tasks: z.array(z.object({ name: z.string(), message: z.string().trim().min(1).max(20_000) })).min(1).max(6),
        })
        .safeParse(args);
      if (!parsed.success) throw new ToolInputError("Pass 1 to 6 tasks, each with a teammate name and message.");

      const results = await Promise.all(
        parsed.data.tasks.map(async (t) => {
          const started = performance.now();
          const mate = team.find((a) => a.name.toLowerCase() === t.name.trim().toLowerCase());
          if (!mate) {
            return { name: t.name, ok: false, ms: 0, output: `There is no teammate called "${t.name}". Available: ${team.map((a) => a.name).join(", ")}.` };
          }
          try {
            const answer = await consultTeammate(db, mate, t.message, router, allowPaid, ctx.signal);
            return { name: mate.name, ok: true, ms: Math.round(performance.now() - started), output: answer };
          } catch (err) {
            return { name: mate.name, ok: false, ms: Math.round(performance.now() - started), output: err instanceof Error ? err.message : "Failed" };
          }
        }),
      );

      return results
        .map((r) => `### ${r.name} (${r.ok ? `${(r.ms / 1000).toFixed(1)}s` : "error"})\n${r.output}`)
        .join("\n\n---\n\n");
    },
  };
}
