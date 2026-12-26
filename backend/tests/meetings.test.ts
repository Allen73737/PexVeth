import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AuthResponseSchema, ConversationDetailSchema, KnowledgeSearchResponseSchema, MeetingListResponseSchema, MeetingResponseSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { inParts, transcriptOf } from "../services/voice/meetings";
import { Transcriber } from "../services/voice/transcriber";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";
import { createTestContext, type TestContext } from "./helpers";

const MODEL = "openrouter:ok-model";
const wav = `data:audio/wav;base64,${Buffer.from("sound").toString("base64")}`;
let fake: FakeProvider;
let ctx: TestContext;
let me: { authorization: string };
let other: { authorization: string };

/** Pretends to be whisper.cpp's server, an OpenAI-style one, something else on that port, or nothing. */
let program: "whisper.cpp" | "openai" | "other" | "none" = "whisper.cpp";
let heard: { url: string; fields: Record<string, string> }[] = [];
let say: () => Response = () => Response.json({ text: " Hello \n there. " });
const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (init?.method === "POST") {
    heard.push({ url, fields: Object.fromEntries([...(init.body as FormData).entries()].map(([k, v]) => [k, typeof v === "string" ? v : v.name])) });
    return say();
  }
  if (program === "none") throw new Error("refused");
  if (url.endsWith("/v1/models")) return program === "openai" ? Response.json({ data: [{ id: "llama" }, { id: "Systran/faster-whisper-small" }] }) : new Response("no", { status: 404 });
  return new Response(program === "whisper.cpp" ? "<title>Whisper.cpp Server</title>" : "<h1>My router</h1>");
}) as typeof fetch;

const register = async (email: string) => {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};
const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, headers = me) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const meeting = async (url: string, method: "GET" | "POST" | "PATCH" = "GET", payload?: object) => MeetingResponseSchema.parse((await call(method, url, payload)).json()).meeting;

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({ LOCAL_PROVIDERS: "true" }, undefined, { fetchImpl, providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }], routerOptions: { sleep: async () => {}, maxRetries: 0 } });
  me = await register("m@example.com");
  other = await register("o@example.com");
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
});
beforeEach(() => {
  program = "whisper.cpp";
  heard = [];
  say = () => Response.json({ text: " Hello \n there. " });
});

describe("speech to text", () => {
  const make = (over: object = {}) => new Transcriber({ LOCAL_PROVIDERS: true, WHISPER_BASE_URL: "http://127.0.0.1:8080/", GROQ_API_KEY: "gsk", ...over } as never, fetchImpl);

  it("uses the Whisper on this PC, of either kind, before Groq", async () => {
    expect(await make().transcribe(wav)).toBe("Hello there.");
    expect(heard).toEqual([{ url: "http://127.0.0.1:8080/inference", fields: { file: "speech.wav", response_format: "json", language: "auto" } }]);
    program = "openai";
    await make().transcribe(wav);
    expect(heard[1]).toMatchObject({ url: "http://127.0.0.1:8080/v1/audio/transcriptions", fields: { model: "Systran/faster-whisper-small" } });
  });

  it("sends nothing to an unknown program on that port, and nothing to Groq when the local one fails", async () => {
    program = "other";
    expect(await make().state()).toEqual({ uses: "groq" });
    expect(await make({ GROQ_API_KEY: undefined }).state()).toEqual({ uses: null });
    await expect(make({ GROQ_API_KEY: undefined }).transcribe(wav)).rejects.toMatchObject({ code: "unavailable" });
    expect(heard).toEqual([]);
    program = "whisper.cpp";
    say = () => new Response("x", { status: 500 });
    await expect(make().transcribe(wav)).rejects.toThrow("Whisper on this PC could not");
    expect(heard.every((h) => h.url.startsWith("http://127.0.0.1"))).toBe(true);
    expect(await make({ LOCAL_PROVIDERS: false }).state()).toEqual({ uses: "groq" });
  });

  it("drops what Whisper writes for silence", async () => {
    for (const text of ["[BLANK_AUDIO]", " (music playing) ", "♪ ♪", "[Music] [Applause]"]) {
      say = () => Response.json({ text });
      expect(await make().transcribe(wav)).toBe("");
    }
    say = () => Response.json({ text: "[laughs] Good one" });
    expect(await make().transcribe(wav)).toBe("[laughs] Good one");
  });
});

describe("meetings", () => {
  it("keeps what was said in order, writes notes, and can be found, discussed and deleted", async () => {
    const { id } = await meeting("/v1/meetings", "POST", { title: "Launch" });
    const at = `/v1/meetings/${id}`;
    expect((await call("POST", `${at}/notes`, { model: MODEL })).json().error.message).toContain("Nothing was said yet");
    const hear = (text: string, ms: number, who: string) => {
      say = () => Response.json({ text });
      return call("POST", `${at}/audio`, { audio: wav, at: ms, who });
    };
    await hear("We launch the xylophone in May.", 65_000, "them");
    expect((await hear("Hello all.", 0, "me")).json()).toEqual({ text: "Hello all." });
    expect((await hear("[BLANK_AUDIO]", 90_000, "me")).json()).toEqual({ text: "" });
    const now = await meeting(at);
    expect(now).toMatchObject({ minutes: 2, hasNotes: false });
    expect(transcriptOf(now.lines)).toBe("[0:00] Me: Hello all.\n[1:05] Others: We launch the xylophone in May.");

    const noted = await meeting(`${at}/notes`, "POST", { model: MODEL });
    expect(noted.notes.length).toBeGreaterThan(0);
    const sent = fake.calls.at(-1)!;
    expect(sent.messages![1]!.content).toContain("Others: We launch the xylophone");
    expect(await meeting(at, "PATCH", { notes: "Launch in May" })).toMatchObject({ notes: "Launch in May", title: "Launch" });

    const found = KnowledgeSearchResponseSchema.parse((await call("POST", "/v1/knowledge/search", { query: "xylophone" })).json()).hits;
    expect(found).toMatchObject([{ source: "meetings", title: "Launch", ref: { meetingId: id } }]);
    expect(found[0]!.snippet).toContain("«xylophone»");

    const chat = (await meeting(`${at}/chat`, "POST", { model: MODEL })).conversationId!;
    expect((await meeting(`${at}/chat`, "POST", { model: MODEL })).conversationId).toBe(chat);
    const detail = ConversationDetailSchema.parse((await call("GET", `/v1/conversations/${chat}`)).json());
    expect(detail.messages.map((m) => m.content)).toEqual([expect.stringContaining("xylophone"), "Launch in May"]);
    // Deleting that chat only unlinks it.
    await call("DELETE", `/v1/conversations/${chat}`);
    expect((await meeting(at)).conversationId).toBeNull();

    for (const [m, u, b] of [["GET", at], ["DELETE", at], ["PATCH", at, { title: "x" }], ["POST", `${at}/audio`, { audio: wav, at: 0, who: "me" }], ["POST", `${at}/notes`, { model: MODEL }], ["POST", `${at}/chat`, { model: MODEL }]] as const) {
      expect((await call(m, u, b, other)).statusCode).toBe(404);
    }
    expect((await call("DELETE", at)).statusCode).toBe(204);
    expect(MeetingListResponseSchema.parse((await call("GET", "/v1/meetings")).json()).meetings).toEqual([]);
  });

  it("condenses a long meeting part by part, and keeps every piece that arrives at once", async () => {
    const { id } = await meeting("/v1/meetings", "POST", { title: "Long" });
    say = () => Response.json({ text: "word ".repeat(500) });
    await Promise.all(Array.from({ length: 12 }, (_, i) => call("POST", `/v1/meetings/${id}/audio`, { audio: wav, at: i * 30_000, who: i % 2 ? "me" : "them" })));
    expect((await meeting(`/v1/meetings/${id}`)).lines).toHaveLength(12);
    const before = fake.calls.length;
    await meeting(`/v1/meetings/${id}/notes`, "POST", { model: MODEL });
    // Two parts, then the notes from both.
    expect(fake.calls.length - before).toBe(3);
    expect(inParts("aa\nbb\ncc", 5)).toEqual(["aa\nbb", "cc"]);
  });

  it("refuses to start when nothing can turn speech into text", async () => {
    program = "none";
    const none = await createTestContext({ LOCAL_PROVIDERS: "true" }, undefined, { fetchImpl, providers: [] });
    try {
      const auth = await none.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "n@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
      const res = await none.app.inject({ method: "POST", url: "/v1/meetings", payload: { title: "x" }, headers: { authorization: `Bearer ${AuthResponseSchema.parse(auth.json()).tokens.accessToken}` } });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.message).toContain("Whisper server on this PC");
    } finally {
      await none.close();
    }
  });
});
