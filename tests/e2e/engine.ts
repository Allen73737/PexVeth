/**
 * The engine for the end-to-end tests: the real one, on a throwaway in-memory database, with one
 * stand-in model behind the real provider code. The stand-in answers over HTTP on this PC only.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buildApp } from "../../backend/app";
import { loadConfig } from "../../backend/core/config";
import { createDatabase } from "../../backend/database/client";

const model = createServer((req, res) => {
  if (req.url?.endsWith("/models")) return res.setHeader("content-type", "application/json").end(JSON.stringify({ data: [{ id: "echo-1", object: "model" }] }));
  let body = "";
  req.on("data", (d) => (body += String(d)));
  req.on("end", () => {
    const { messages, stream } = JSON.parse(body) as { messages: { role: string; content: unknown }[]; stream?: boolean };
    const last = messages.filter((m) => m.role === "user").at(-1)?.content;
    const text = `You said: ${typeof last === "string" ? last : JSON.stringify(last)}`;
    const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
    if (!stream) return res.setHeader("content-type", "application/json").end(JSON.stringify({ id: "1", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage }));
    res.setHeader("content-type", "text/event-stream");
    for (const word of text.split(/(?<= )/)) res.write(`data: ${JSON.stringify({ id: "1", choices: [{ index: 0, delta: { content: word }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: "1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));

const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "warn",
  DEPLOYMENT: "desktop",
  PORT: process.env.E2E_ENGINE_PORT ?? "7411",
  PGLITE_DATA_DIR: "memory://",
  // A model on this PC, so it is free. Nothing listens on the address given for Ollama.
  LOCAL_PROVIDERS: "true",
  OLLAMA_BASE_URL: "http://127.0.0.1:9/v1",
  LMSTUDIO_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
  CORS_ORIGINS: process.env.E2E_WEB_ORIGIN ?? "http://localhost:1421",
});
const database = await createDatabase(config);
await database.migrate();
const app = await buildApp({ config, database });
await app.listen({ host: config.HOST, port: config.PORT });
