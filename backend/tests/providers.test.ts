import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProviderError, type ChatStreamEvent } from "@pexveth/provider-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { ProviderRegistry, type ProviderEntry } from "../providers/registry";
import { ChatRouter, parseModelRef } from "../providers/router";
import { readSseData } from "../providers/sse";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let adapter: OpenAICompatibleAdapter;

beforeAll(async () => {
  fake = await startFakeProvider();
  adapter = new OpenAICompatibleAdapter({
    id: "openrouter",
    displayName: "Fake Router",
    locality: "cloud",
    baseUrl: fake.baseUrl,
    apiKey: "sk-test-secret-value",
    freeTier: "pricing_field",
  });
});
afterAll(async () => {
  await fake.close();
});

async function collect(it: AsyncIterable<ChatStreamEvent>) {
  const events: ChatStreamEvent[] = [];
  for await (const e of it) events.push(e);
  return events;
}

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ProviderError);
  return err as ProviderError;
}

const msg = [{ role: "user" as const, content: "hi" }];

describe("readSseData", () => {
  it("handles chunk splits, CRLF, comments and multi-line data", async () => {
    const enc = new TextEncoder();
    const parts = ["data: a\r", "\n\r\n: comment\n", "data: b\ndata: c\n\n", "data: tail"];
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(enc.encode(p));
        c.close();
      },
    });
    const out: string[] = [];
    for await (const d of readSseData(stream)) out.push(d);
    expect(out).toEqual(["a", "b\nc", "tail"]);
  });
});

describe("OpenAICompatibleAdapter (contract)", () => {
  it("lists chat models only, with free tier from pricing and never inventing prices", async () => {
    const models = await adapter.listModels();
    const ids = models.map((m) => m.providerModelId);
    expect(ids).toContain("ok-model");
    expect(ids).not.toContain("text-embedding-3-small");
    const ok = models.find((m) => m.providerModelId === "ok-model");
    const paid = models.find((m) => m.providerModelId === "paid-model");
    expect(ok).toMatchObject({ freeTier: true, contextWindow: 8192, displayName: "OK Model" });
    expect(paid?.freeTier).toBe(false);
    expect(paid?.pricing).toEqual({ inputPerMTok: 1, outputPerMTok: 2 });
    expect(fake.calls.at(-1)?.auth).toBe("Bearer sk-test-secret-value");
  });

  it("streams deltas then exactly one done with provider-reported usage", async () => {
    const events = await collect(adapter.chatStream({ providerModelId: "ok-model", messages: msg, requestId: "req_1" }));
    const deltas = events.filter((e) => e.type === "delta").map((e) => (e.type === "delta" ? e.text : ""));
    expect(deltas.join("")).toBe("Hello world");
    expect(events.filter((e) => e.type === "done")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "done",
      finishReason: "stop",
      usage: { inputTokens: 7, outputTokens: 3, source: "provider_reported" },
    });
  });

  it("returns a non-streaming completion", async () => {
    const result = await adapter.chat({ providerModelId: "ok-model", messages: msg, requestId: "req_2" });
    expect(result).toMatchObject({ text: "Hello there", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 2 } });
  });

  it.each([
    ["rate-limited", "rate_limited", true],
    ["server-error", "server_error", true],
    ["context-too-long", "context_length", false],
    ["bad-key", "authentication", false],
  ] as const)("maps %s to kind %s", async (model, kind, retryable) => {
    const err = await failure(collect(adapter.chatStream({ providerModelId: model, messages: msg, requestId: "r" })));
    expect(err.kind).toBe(kind);
    expect(err.retryable).toBe(retryable);
    expect(err.message).not.toContain("sk-test-secret-value");
  });

  it("parses retry-after into retryAfterMs", async () => {
    const err = await failure(collect(adapter.chatStream({ providerModelId: "rate-limited", messages: msg, requestId: "r" })));
    expect(err.details.retryAfterMs).toBe(0);
  });

  it("surfaces mid-stream provider errors after partial output", async () => {
    const seen: ChatStreamEvent[] = [];
    const err = await failure(
      (async () => {
        for await (const e of adapter.chatStream({ providerModelId: "midstream-error", messages: msg, requestId: "r" })) seen.push(e);
      })(),
    );
    expect(seen).toEqual([{ type: "delta", text: "Partial " }]);
    expect(err.kind).toBe("server_error");
  });

  it("reports cancelled when the caller aborts", async () => {
    const ac = new AbortController();
    ac.abort();
    const err = await failure(collect(adapter.chatStream({ providerModelId: "ok-model", messages: msg, requestId: "r", signal: ac.signal })));
    expect(err.kind).toBe("cancelled");
  });

  it("reports network errors for unreachable local servers with a helpful message", async () => {
    const offline = new OpenAICompatibleAdapter({
      id: "ollama",
      displayName: "Ollama",
      locality: "local",
      baseUrl: "http://127.0.0.1:9/v1",
      freeTier: "local",
    });
    const err = await failure(offline.listModels());
    expect(err.kind).toBe("network");
    expect(err.message).toMatch(/not running/);
    expect((await offline.healthCheck()).ok).toBe(false);
  });
});

describe("ProviderRegistry", () => {
  it("reports an unreachable provider as unavailable with zero models", async () => {
    const offline: ProviderEntry = {
      id: "lmstudio",
      displayName: "LM Studio",
      locality: "local",
      adapter: new OpenAICompatibleAdapter({ id: "lmstudio", displayName: "LM Studio", locality: "local", baseUrl: "http://127.0.0.1:9/v1", freeTier: "local" }),
    };
    const registry = new ProviderRegistry([offline]);
    const [entry] = await registry.catalog();
    expect(entry?.health.ok).toBe(false);
    expect(entry?.models).toEqual([]);
  });
});

describe("ChatRouter", () => {
  const entry = (): ProviderEntry => ({ id: "openrouter", displayName: "Fake Router", locality: "cloud", adapter });
  const noSleep = async () => {};

  it("parses model refs whose ids contain ':' and '/'", () => {
    expect(parseModelRef("openrouter:meta-llama/llama-3:free")).toEqual({ provider: "openrouter", modelId: "meta-llama/llama-3:free" });
    expect(parseModelRef("nope")).toBeNull();
    expect(parseModelRef(":x")).toBeNull();
  });

  it("streams from the selected model and announces the route", async () => {
    const router = new ChatRouter(new ProviderRegistry([entry()]), { sleep: noSleep });
    const events = await collect(router.stream({ model: "openrouter:ok-model", messages: msg, allowPaid: false, allowFallback: true, requestId: "r" }) as AsyncIterable<ChatStreamEvent>);
    expect(events[0]).toMatchObject({ type: "route", model: "openrouter:ok-model", reason: "selected" });
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  it("retries a transient failure, then succeeds", async () => {
    const flaky = await startFakeProvider({ flakyOnce: ["ok-model"] });
    try {
      const a = new OpenAICompatibleAdapter({ id: "groq", displayName: "Flaky", locality: "cloud", baseUrl: flaky.baseUrl, freeTier: "all" });
      const router = new ChatRouter(new ProviderRegistry([{ id: "groq", displayName: "Flaky", locality: "cloud", adapter: a }]), { sleep: noSleep });
      const events = await collect(router.stream({ model: "groq:ok-model", messages: msg, allowPaid: false, allowFallback: false, requestId: "r" }) as AsyncIterable<ChatStreamEvent>);
      expect(events.map((e) => e.type)).toEqual(["route", "retry", "delta", "delta", "delta", "done"]);
    } finally {
      await flaky.close();
    }
  });

  it("falls back to a free model when the chosen one fails, but never to a paid one without consent", async () => {
    const router = new ChatRouter(new ProviderRegistry([entry()]), { sleep: noSleep, maxRetries: 0, maxFallbacks: 10 });
    const candidates = await router.candidates({ model: "openrouter:server-error", allowPaid: false, allowFallback: true });
    expect(candidates[0]?.providerModelId).toBe("server-error");
    expect(candidates.slice(1).every((m) => m.freeTier)).toBe(true);
    expect(candidates.map((m) => m.providerModelId)).not.toContain("paid-model");

    const withPaid = await router.candidates({ model: "auto", allowPaid: true, allowFallback: true });
    expect(withPaid.map((m) => m.providerModelId)).toContain("paid-model");
    // Free models still rank ahead of paid ones.
    expect(withPaid.at(-1)?.providerModelId).toBe("paid-model");
  });

  it("does not retry or fall back after output has started", async () => {
    const router = new ChatRouter(new ProviderRegistry([entry()]), { sleep: noSleep });
    const seen: string[] = [];
    const err = await failure(
      (async () => {
        for await (const e of router.stream({ model: "openrouter:midstream-error", messages: msg, allowPaid: false, allowFallback: true, requestId: "r" })) seen.push(e.type);
      })(),
    );
    expect(seen).toEqual(["route", "delta"]);
    expect(err.kind).toBe("server_error");
  });

  it("does not fall back on permanent errors such as a bad key", async () => {
    const router = new ChatRouter(new ProviderRegistry([entry()]), { sleep: noSleep });
    const seen: string[] = [];
    const err = await failure(
      (async () => {
        for await (const e of router.stream({ model: "openrouter:bad-key", messages: msg, allowPaid: false, allowFallback: true, requestId: "r" })) seen.push(e.type);
      })(),
    );
    expect(err.kind).toBe("authentication");
    expect(seen).toEqual(["route"]);
  });

  it("opens the circuit after repeated failures and skips the provider while cooling down", async () => {
    let t = 0;
    const router = new ChatRouter(new ProviderRegistry([entry()]), { sleep: noSleep, maxRetries: 0, breakerThreshold: 2, now: () => t });
    for (let i = 0; i < 2; i++) {
      await failure(collect(router.stream({ model: "openrouter:server-error", messages: msg, allowPaid: false, allowFallback: false, requestId: "r" }) as AsyncIterable<ChatStreamEvent>));
    }
    expect(router.breakerState("openrouter")).toBe("open");
    const err = await failure(collect(router.stream({ model: "openrouter:ok-model", messages: msg, allowPaid: false, allowFallback: false, requestId: "r" }) as AsyncIterable<ChatStreamEvent>));
    expect(err.kind).toBe("overloaded");
    t = 61_000;
    expect(router.breakerState("openrouter")).toBe("closed");
  });

  it("explains when nothing is available instead of inventing a model", async () => {
    const router = new ChatRouter(new ProviderRegistry([]));
    const err = await failure(router.candidates({ model: "auto", allowPaid: false, allowFallback: true }));
    expect(err.kind).toBe("not_found");
    expect(err.message).toMatch(/No free models/);
  });
});
