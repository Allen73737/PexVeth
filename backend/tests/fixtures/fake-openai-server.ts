/**
 * TEST-ONLY fake of an OpenAI-compatible provider (D-009). Behaviour is chosen by model id so
 * one server covers every contract scenario. Never imported by production code.
 */
import Fastify, { type FastifyInstance } from "fastify";

export interface FakeProvider {
  baseUrl: string;
  calls: { path: string; model?: string; auth?: string; stream?: boolean; messages?: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }[];
  close(): Promise<void>;
}

export const FAKE_MODELS = [
  { id: "ok-model", name: "OK Model", context_length: 8192, pricing: { prompt: "0", completion: "0" } },
  { id: "paid-model", name: "Paid Model", context_length: 128000, pricing: { prompt: "0.000001", completion: "0.000002" } },
  { id: "rate-limited", pricing: { prompt: "0", completion: "0" } },
  { id: "server-error", pricing: { prompt: "0", completion: "0" } },
  { id: "context-too-long", pricing: { prompt: "0", completion: "0" } },
  { id: "midstream-error", pricing: { prompt: "0", completion: "0" } },
  { id: "bad-key", pricing: { prompt: "0", completion: "0" } },
  // Calls the first tool it is offered (streamed in fragments, as real providers do).
  { id: "tool-model", pricing: { prompt: "0", completion: "0" } },
  // Detected as image-capable from its name.
  { id: "vision-model", pricing: { prompt: "0", completion: "0" } },
  { id: "vision-tool-model", pricing: { prompt: "0", completion: "0" } },
  { id: "text-embedding-3-small" },
  { id: "free-embed", pricing: { prompt: "0", completion: "0" } },
  { id: "short-embed", pricing: { prompt: "0", completion: "0" } },
  // Understands that a car is a vehicle, which keyword search can't.
  { id: "meaning-embed", pricing: { prompt: "0", completion: "0" } },
];

const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
const chunk = (text: string) => sse({ id: "cmpl_1", choices: [{ delta: { content: text }, finish_reason: null }] });

export async function startFakeProvider(options: { flakyOnce?: string[] } = {}): Promise<FakeProvider> {
  // Close at once: a cancelled request can leave a connection that never carried anything, kept for 72 s.
  const app: FastifyInstance = Fastify({ logger: false, forceCloseConnections: true });
  const calls: FakeProvider["calls"] = [];
  const flaky = new Set(options.flakyOnce ?? []);

  app.get("/v1/models", async (req) => {
    calls.push({ path: "/models", auth: req.headers.authorization });
    return { object: "list", data: FAKE_MODELS };
  });

  // One number per text: its length. Answers out of order, as the contract allows.
  app.post("/v1/embeddings", async (req) => {
    const body = req.body as { model: string; input: string[] };
    calls.push({ path: "/embeddings", model: body.model });
    const meaning = (t: string) => [/\b(car|vehicle|automobile)/i.test(t) ? 1 : 0, /\b(dinner|meal|food)/i.test(t) ? 1 : 0, 0.1];
    const data = body.input.map((text, index) => ({ object: "embedding", index, embedding: body.model === "meaning-embed" ? meaning(text) : [text.length, 0.5] })).reverse();
    return { object: "list", data: body.model === "short-embed" ? data.slice(1) : data, usage: { prompt_tokens: 4, total_tokens: 4 } };
  });

  app.post("/v1/chat/completions", async (req, reply) => {
    const body = req.body as {
      model: string;
      stream?: boolean;
      messages: { role: string; content: unknown }[];
      tools?: { function: { name: string } }[];
    };
    calls.push({ path: "/chat/completions", model: body.model, auth: req.headers.authorization, stream: body.stream, messages: body.messages, tools: body.tools });

    if (flaky.delete(body.model)) {
      return reply.status(503).send({ error: { message: "temporarily overloaded" } });
    }
    switch (body.model) {
      case "rate-limited":
        return reply.status(429).header("retry-after", "0").send({ error: { message: "Rate limit reached" } });
      case "server-error":
        return reply.status(500).send({ error: { message: "internal" } });
      case "context-too-long":
        return reply.status(400).send({ error: { message: "This model's maximum context length is 8192 tokens", code: "context_length_exceeded" } });
      case "bad-key":
        return reply.status(401).send({ error: { message: "Invalid API Key" } });
    }

    // "TOOL <name> <json args>" in the latest user message picks the tool; otherwise the first offered.
    const lastUser = [...body.messages].reverse().find((m) => m.role === "user" && typeof m.content === "string");
    const directive = typeof lastUser?.content === "string" ? /^TOOL (\w+)\s*(.*)$/s.exec(lastUser.content) : null;
    const tool = body.model.endsWith("tool-model") && (directive?.[1] ?? body.tools?.[0]?.function.name);
    const toolArgs = directive ? directive[2] || "{}" : '{"city":"Paris"}';
    const afterUser = body.messages.slice(body.messages.lastIndexOf(lastUser!) + 1);
    const answeredTool = afterUser.some((m) => m.role === "tool");
    if (tool && body.tools?.length && !answeredTool && body.stream) {
      const half = Math.ceil(toolArgs.length / 2);
      reply.raw.writeHead(200, { "content-type": "text/event-stream" });
      reply.raw.write(sse({ id: "cmpl_t", choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: tool, arguments: "" } }] }, finish_reason: null }] }));
      reply.raw.write(sse({ id: "cmpl_t", choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: toolArgs.slice(0, half) } }] }, finish_reason: null }] }));
      reply.raw.write(sse({ id: "cmpl_t", choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: toolArgs.slice(half) } }] }, finish_reason: null }] }));
      reply.raw.write(sse({ id: "cmpl_t", choices: [{ delta: {}, finish_reason: "tool_calls" }] }));
      reply.raw.write(sse({ id: "cmpl_t", choices: [], usage: { prompt_tokens: 12, completion_tokens: 8 } }));
      reply.raw.write("data: [DONE]\n\n");
      reply.raw.end();
      return reply;
    }

    // "SAY <text>" makes the model answer with exactly that text.
    // Asked to mark an answer in the test lab, it likes greetings.
    const marking = String(body.messages[0]?.content).startsWith("You mark one answer");
    const verdict = marking ? (/<answer>\nHello/.test(String(lastUser?.content)) ? '{"why":"It greets.","score":9}' : '{"why":"No greeting.","score":1}') : undefined;
    const say = verdict ?? (typeof lastUser?.content === "string" ? /^SAY (.*)$/s.exec(lastUser.content)?.[1] : undefined);
    if (say && body.stream) {
      reply.raw.writeHead(200, { "content-type": "text/event-stream" });
      reply.raw.write(chunk(say));
      reply.raw.write(sse({ id: "cmpl_1", choices: [{ delta: {}, finish_reason: "stop" }] }));
      reply.raw.write(sse({ id: "cmpl_1", choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
      reply.raw.end("data: [DONE]\n\n");
      return reply;
    }

    if (!body.stream) {
      return {
        id: "cmpl_1",
        choices: [{ message: { role: "assistant", content: "Hello there" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      };
    }

    reply.raw.writeHead(200, { "content-type": "text/event-stream" });
    if (body.model === "midstream-error") {
      reply.raw.write(chunk("Partial "));
      reply.raw.write(sse({ error: { message: "upstream died", code: 502 } }));
      reply.raw.end();
      return reply;
    }
    // Split one event across writes and use CRLF to exercise the parser.
    reply.raw.write(": keep-alive\r\n\r\n");
    reply.raw.write(chunk("Hel"));
    const second = chunk("lo");
    reply.raw.write(second.slice(0, 10));
    reply.raw.write(second.slice(10));
    reply.raw.write(chunk(" world"));
    reply.raw.write(sse({ id: "cmpl_1", choices: [{ delta: {}, finish_reason: "stop" }] }));
    reply.raw.write(sse({ id: "cmpl_1", choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    reply.raw.write("data: [DONE]\n\n");
    reply.raw.end();
    return reply;
  });

  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  return { baseUrl: `${address}/v1`, calls, close: () => app.close() };
}
