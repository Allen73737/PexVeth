// A tiny MCP server for tests: newline-delimited JSON-RPC over stdio.
// Tools: echo {text}, fail {}, env_has {name}, ask_client {} (sends the client a sampling request).
import { createInterface } from "node:readline";

process.stdout.write("fake-mcp: starting (a log line that is not JSON-RPC)\n");
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const waiting = new Map();
let nextId = 1;

const tools = [
  { name: "echo", description: "Echo text back", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "fail", description: "Always reports an error", inputSchema: { type: "object", properties: {} } },
  { name: "env_has", description: "Whether an environment variable is set", inputSchema: { type: "object", properties: { name: { type: "string" } } } },
  { name: "ask.client", description: "Asks the client to run a model", inputSchema: { type: "object", properties: {} } },
];

const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    waiting.get(msg.id)?.(msg);
    return;
  }
  if (msg.method === "initialize") return send({ id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "fake-mcp", version: "1" } } });
  if (msg.method === "notifications/initialized") return;
  if (msg.method === "resources/list") {
    const [a, b] = [{ uri: "notes://today", name: "today.md", description: "Today's notes" }, { uri: "pic://1", name: "logo.png", mimeType: "image/png" }];
    return send({ id: msg.id, result: msg.params?.cursor ? { resources: [b] } : { resources: [a, { name: "no address" }], nextCursor: "2" } });
  }
  if (msg.method === "resources/read") {
    if (msg.params.uri === "pic://1") return send({ id: msg.id, result: { contents: [{ uri: "pic://1", blob: "AAAA" }] } });
    return send({ id: msg.id, result: { contents: [{ uri: msg.params.uri, text: "Buy milk" }] } });
  }
  if (msg.method === "prompts/list") return send({ id: msg.id, result: { prompts: [{ name: "review", title: "Review code", arguments: [{ name: "language", required: true }, { name: "tone", description: "How to say it" }] }] } });
  if (msg.method === "prompts/get") {
    const { language, tone } = msg.params.arguments;
    if (!language) return send({ id: msg.id, error: { code: -32602, message: "language is missing" } });
    return send({ id: msg.id, result: { messages: [{ role: "user", content: { type: "text", text: `Review this ${language}${tone ? `, ${tone}` : ""}` } }] } });
  }
  if (msg.method === "tools/list") {
    // Two pages, to exercise cursors.
    return msg.params?.cursor ? send({ id: msg.id, result: { tools: tools.slice(2) } }) : send({ id: msg.id, result: { tools: tools.slice(0, 2), nextCursor: "p2" } });
  }
  if (msg.method === "tools/call") {
    const { name, arguments: args = {} } = msg.params;
    if (name === "echo") return send({ id: msg.id, result: text(`echo: ${args.text}`) });
    if (name === "fail") return send({ id: msg.id, result: text("disk is full", true) });
    if (name === "env_has") return send({ id: msg.id, result: text(String(process.env[args.name] !== undefined)) });
    if (name === "ask.client") {
      const id = `s${nextId++}`;
      const answer = await new Promise((resolve) => {
        waiting.set(id, resolve);
        send({ id, method: "sampling/createMessage", params: { messages: [] } });
      });
      return send({ id: msg.id, result: text(answer.error ? `refused: ${answer.error.code}` : "the client ran a model") });
    }
    return send({ id: msg.id, error: { code: -32602, message: `unknown tool ${name}` } });
  }
  if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: "method not found" } });
});
