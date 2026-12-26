import { and, eq } from "drizzle-orm";
import type { WorkflowNode } from "@pexveth/api-contracts";
import { ProviderError } from "@pexveth/provider-contracts";
import { createId } from "@pexveth/shared-utils";
import { USER_FACING } from "../../api/chat-stream";
import type { Database } from "../../database/client";
import { agents } from "../../database/schema";
import type { ChatRouter } from "../../providers/router";
import { personaOf } from "../agents/persona";
import type { ConversationService } from "../chat/service";
import { ToolInputError } from "../chat/tools";
import type { ConnectionService } from "../connections/service";
import type { BrowserService } from "../browser/service";
import { BrowserError } from "../browser/session";
import type { ImageService } from "../images/service";
import { AppError } from "../../core/errors";
import { runCode } from "./sandbox";
import { StepError } from "./step-error";
import { render, type TemplateContext } from "./template";

export { StepError };

const AI_TIMEOUT_MS = 180_000;
const HTTP_TIMEOUT_MS = 30_000;
const MAX_HTTP_BYTES = 1024 * 1024;

export interface StepDeps {
  db: Database;
  router: ChatRouter;
  conversations: ConversationService;
  connections: ConnectionService;
  images: ImageService;
  browser: BrowserService;
  fetchImpl: typeof fetch;
  /** Opens a sealed HTTP header value. */
  openHeader: (sealed: string) => string | null;
  ownerId: string;
  workflowName: string;
  signal: AbortSignal;
  now: () => Date;
}

/** What a step did: a result for later steps, or a pause. */
export type StepOutcome =
  | { kind: "done"; output: unknown }
  | { kind: "ask"; ask: string; pending: unknown }
  | { kind: "wait"; until: Date };


/** One answer from a model. A named model is used only if it is free: a workflow runs while nobody watches. */
async function complete(deps: StepDeps, model: string, messages: { role: "system" | "user"; content: string }[]): Promise<string> {
  let text = "";
  try {
    for await (const event of deps.router.stream({
      model: model as never,
      // `chain` drops the consent a named model would carry, so a paid one is refused (as for agent routines).
      ...(model === "auto" ? {} : { chain: [model as never] }),
      allowPaid: false,
      allowFallback: true,
      messages,
      requestId: createId("request"),
      signal: AbortSignal.any([deps.signal, AbortSignal.timeout(AI_TIMEOUT_MS)]),
    })) {
      if (event.type === "route") text = "";
      else if (event.type === "delta") text += event.text;
    }
  } catch (err) {
    if (err instanceof ProviderError) throw new StepError(`The model couldn't answer: ${USER_FACING[err.kind] ?? err.message}`);
    throw err;
  }
  if (!text.trim()) throw new StepError("The model gave no answer.");
  return text.trim();
}

/** Takes the first JSON object or list out of a model's answer, which may wrap it in prose or a code fence. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
  const first = text.search(/[[{]/);
  const last = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  const candidates = [fenced, text, first >= 0 && last > first ? text.slice(first, last + 1) : undefined].filter((c): c is string => !!c && c.trim().length > 0);
  for (const c of candidates) {
    try {
      return JSON.parse(c.trim());
    } catch {
      // try the next way of reading it
    }
  }
  throw new StepError("The model's answer wasn't valid JSON.");
}

const splitAddresses = (raw: string) =>
  raw
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter(Boolean);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function compare(op: string, left: string, right: string): boolean {
  switch (op) {
    case "equals":
      return left.trim() === right.trim();
    case "not_equals":
      return left.trim() !== right.trim();
    case "contains":
      return left.toLowerCase().includes(right.toLowerCase());
    case "not_contains":
      return !left.toLowerCase().includes(right.toLowerCase());
    case "is_empty":
      return left.trim() === "" || left.trim() === "[]" || left.trim() === "{}";
    case "not_empty":
      return !(left.trim() === "" || left.trim() === "[]" || left.trim() === "{}");
    case "greater":
    case "less": {
      const a = Number(left);
      const b = Number(right);
      if (Number.isNaN(a) || Number.isNaN(b)) throw new StepError(`"${left.slice(0, 40)}" and "${right.slice(0, 40)}" must both be numbers to compare.`);
      return op === "greater" ? a > b : a < b;
    }
    case "matches": {
      if (right.length > 200) throw new StepError("The pattern is too long.");
      try {
        return new RegExp(right, "i").test(left.slice(0, 100_000));
      } catch {
        throw new StepError("The pattern isn't a valid regular expression.");
      }
    }
    default:
      throw new StepError(`Unknown comparison ${op}.`);
  }
}

/** Runs one action step. Triggers are not run here: their output is the run's input. */
export async function runStep(node: WorkflowNode, ctx: TemplateContext, deps: StepDeps): Promise<StepOutcome> {
  const r = (t: string) => render(t, ctx);
  switch (node.type) {
    case "ai": {
      const c = node.config;
      const system = [c.system ? r(c.system) : "", c.json ? "Answer with JSON only, no other text." : ""].filter(Boolean).join("\n\n");
      const text = await complete(deps, c.model, [...(system ? [{ role: "system" as const, content: system }] : []), { role: "user", content: r(c.prompt) }]);
      return { kind: "done", output: c.json ? { text, json: extractJson(text) } : { text } };
    }
    case "agent": {
      const [agent] = await deps.db
        .select()
        .from(agents)
        .where(and(eq(agents.id, node.config.agentId), eq(agents.ownerId, deps.ownerId)))
        .limit(1);
      if (!agent) throw new StepError("That agent no longer exists.");
      // The agent answers as itself, from its own memory, with no tools: nothing leaves PexVeth from here.
      const text = await complete(deps, agent.modelRef, [
        { role: "system", content: `${await personaOf(deps.db, agent)}\n\nA workflow the user built is asking you. You have no tools now; answer directly and completely.` },
        { role: "user", content: r(node.config.prompt) },
      ]);
      return { kind: "done", output: { text, agent: agent.name } };
    }
    case "http": {
      const c = node.config;
      const url = r(c.url).trim();
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new StepError(`"${url.slice(0, 100)}" isn't a web address.`);
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new StepError("Only http and https addresses can be called.");
      const headers: Record<string, string> = { "user-agent": "PexVeth-Workflow/1" };
      for (const h of c.headers) {
        const sealed = (h as { sealed?: string }).sealed;
        const value = sealed ? deps.openHeader(sealed) : null;
        if (value === null) throw new StepError(`The saved value of header ${h.name} can't be read on this PC. Enter it again.`);
        headers[h.name.toLowerCase()] = render(value, ctx);
      }
      const body = c.body && c.method !== "GET" ? r(c.body) : undefined;
      if (body !== undefined && !headers["content-type"]) headers["content-type"] = /^\s*[[{]/.test(body) ? "application/json" : "text/plain";
      let res: Response;
      try {
        res = await deps.fetchImpl(parsed, { method: c.method, headers, ...(body !== undefined ? { body } : {}), redirect: "follow", signal: AbortSignal.any([deps.signal, AbortSignal.timeout(HTTP_TIMEOUT_MS)]) });
      } catch (err) {
        throw new StepError(err instanceof Error && err.name === "TimeoutError" ? `${parsed.host} didn't answer within 30 seconds.` : `Couldn't reach ${parsed.host}.`);
      }
      const raw = await readCapped(res);
      let data: unknown = raw;
      if ((res.headers.get("content-type") ?? "").includes("json")) {
        try {
          data = JSON.parse(raw);
        } catch {
          // keep the text
        }
      }
      const output = { status: res.status, ok: res.ok, body: data, contentType: res.headers.get("content-type") };
      if (!res.ok) throw Object.assign(new StepError(`${parsed.host} answered ${res.status}.`), { output });
      return { kind: "done", output };
    }
    case "condition": {
      const left = r(node.config.left);
      const right = r(node.config.right);
      return { kind: "done", output: { result: compare(node.config.op, left, right), left: left.slice(0, 500), right: right.slice(0, 500) } };
    }
    case "set": {
      const out: Record<string, unknown> = {};
      for (const f of node.config.fields) {
        const v = r(f.value);
        if (node.config.parseJson) {
          try {
            out[f.key] = JSON.parse(v);
            continue;
          } catch {
            // not JSON: keep the text
          }
        }
        out[f.key] = v;
      }
      return { kind: "done", output: out };
    }
    case "code": {
      const { result, logs } = await runCode(node.config.code, ctx);
      return { kind: "done", output: { result, ...(logs ? { logs } : {}) } };
    }
    case "approval":
      return { kind: "ask", ask: r(node.config.message), pending: null };
    case "wait":
      return { kind: "wait", until: new Date(deps.now().getTime() + node.config.minutes * 60_000) };
    case "email.send": {
      const c = node.config;
      const to = splitAddresses(r(c.to));
      if (!to.length || to.length > 10) throw new StepError("Give one to ten email addresses.");
      const wrong = to.find((a) => !EMAIL.test(a));
      if (wrong) throw new StepError(`"${wrong}" isn't an email address.`);
      const subject = r(c.subject).replace(/[\r\n]+/g, " ").trim().slice(0, 300);
      const text = r(c.body).trim();
      if (!subject || !text) throw new StepError("The subject and message can't be empty once filled in.");
      const { account } = await deps.connections.mailbox(deps.ownerId, c.account).catch((e: unknown) => {
        throw e instanceof ToolInputError ? new StepError(e.message) : e;
      });
      const letter = { account, to, subject, text };
      const allowed = new Set(c.sendWithoutAsking.map((a) => a.toLowerCase()));
      if (to.every((a) => allowed.has(a.toLowerCase()))) return { kind: "done", output: await sendLetter(deps, letter) };
      return { kind: "ask", ask: `Send from ${account} to ${to.join(", ")}\nSubject: ${subject}\n\n${text}`, pending: letter };
    }
    case "email.list": {
      const c = node.config;
      try {
        const { client, account } = await deps.connections.mailbox(deps.ownerId, c.account);
        const messages = await client.list({ limit: c.limit, days: c.days, ...(c.unread ? { unread: true } : {}), ...(c.from ? { from: r(c.from) } : {}) });
        return { kind: "done", output: { account, count: messages.length, messages } };
      } catch (err) {
        throw new StepError(err instanceof Error ? err.message : "Couldn't read the inbox.");
      }
    }
    case "picture": {
      const prompt = r(node.config.prompt).trim().slice(0, 4_000);
      if (!prompt) throw new StepError("There is nothing to draw: the description is empty.");
      const made = await deps.images.make({ prompt, maker: node.config.maker, shape: node.config.shape, signal: deps.signal }).catch((err: unknown) => {
        throw err instanceof AppError ? new StepError(err.message) : err;
      });
      const chat = await deps.conversations.create(deps.ownerId, { title: r(node.config.title).slice(0, 120) || deps.workflowName });
      await deps.conversations.addPicture(deps.ownerId, chat.id, { prompt, image: made.image, modelRef: made.maker.id, latencyMs: made.latencyMs });
      return { kind: "done", output: { conversationId: chat.id, prompt } };
    }
    case "browser": {
      const actions = node.config.actions.map((a) => (a.do === "open" ? { ...a, url: r(a.url) } : a.do === "type" ? { ...a, text: r(a.text) } : a.do === "choose" ? { ...a, option: r(a.option) } : a));
      try {
        return { kind: "done", output: await deps.browser.replay(deps.ownerId, actions, deps.signal) };
      } catch (err) {
        throw err instanceof BrowserError ? new StepError(err.message) : err;
      }
    }
    case "chat.post": {
      const title = r(node.config.title).slice(0, 120) || deps.workflowName;
      const chat = await deps.conversations.create(deps.ownerId, {
        title,
        seed: { user: `From the workflow "${deps.workflowName}"`, assistant: r(node.config.content), modelRef: "workflow" },
      });
      return { kind: "done", output: { conversationId: chat.id, title } };
    }
    default:
      throw new StepError(`${node.name} can't run as a step.`);
  }
}

export interface Letter {
  account: string;
  to: string[];
  subject: string;
  text: string;
}

/** Sends exactly the letter the user saw. */
export async function sendLetter(deps: Pick<StepDeps, "connections" | "ownerId">, letter: Letter): Promise<unknown> {
  try {
    const { client } = await deps.connections.mailbox(deps.ownerId, letter.account);
    await client.send({ to: letter.to, subject: letter.subject, text: letter.text });
  } catch (err) {
    throw new StepError(err instanceof Error ? err.message : "The email couldn't be sent.");
  }
  return { sent: true, to: letter.to, subject: letter.subject, from: letter.account };
}

/** The items a repeat goes through: a JSON list, or one item per line of text. */
export function itemsOf(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    const value = JSON.parse(trimmed) as unknown;
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") throw new StepError("The list to repeat over is a single object. Point at the list inside it.");
  } catch (err) {
    if (err instanceof StepError) throw err;
    if (trimmed.startsWith("[")) throw new StepError("The list to repeat over isn't valid JSON.");
  }
  return trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_HTTP_BYTES) {
      await reader.cancel();
      throw new StepError("The answer was larger than 1 MB.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
