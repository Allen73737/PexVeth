import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ConversationDetailSchema, PictureMakersResponseSchema } from "@pexveth/api-contracts";
import { loadConfig } from "../core/config";
import { ImageService } from "../services/images/service";
import { createTestContext, type TestContext } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const FLUX = "cloudflare:@cf/black-forest-labs/flux-1-schnell";
const SD = "sdwebui:dreamshaper_8.safetensors [abc]";
const CUSTOM = "openai_compatible:gpt-image-1";

const seen: { url: string; auth: string | null; body: unknown }[] = [];
let answer: (() => Response) | null = null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Stands in for the three services. */
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/sdapi/v1/sd-models")) return json([{ title: "dreamshaper_8.safetensors [abc]", model_name: "dreamshaper_8" }]);
  seen.push({ url, auth: new Headers(init?.headers).get("authorization"), body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
  if (answer) return answer();
  if (url.includes("/sdapi/v1/")) return json({ images: [PNG] });
  if (url.includes("flux")) return json({ result: { image: PNG }, success: true });
  if (url.includes("/ai/run/")) return new Response(Buffer.from(PNG, "base64"), { headers: { "content-type": "image/png" } });
  if (url.includes("/images/")) return json({ data: [{ url: "https://cdn.example/p.png" }] });
  if (url.startsWith("https://cdn.example/")) return new Response(Buffer.from(PNG, "base64"));
  return json({}, 404);
}) as typeof fetch;

const ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "cf-token", OPENAI_COMPATIBLE_BASE_URL: "https://img.example/v1", OPENAI_COMPATIBLE_API_KEY: "sk", OPENAI_COMPATIBLE_IMAGE_MODEL: "gpt-image-1", LOCAL_PROVIDERS: "true" };
let ctx: TestContext;
let headers: { authorization: string };
beforeAll(async () => {
  ctx = await createTestContext(ENV, undefined, { fetchImpl: fakeFetch, providers: [] });
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "p@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  headers = { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
});
afterAll(() => ctx.close());

const newChat = async () => (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers, payload: {} })).json().conversation.id as string;
const make = (id: string, payload: object) => ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/picture`, headers, payload });
const detail = async (id: string) => ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers })).json());

describe("pictures", () => {
  it("lists only what is set up or running, and says what is local", async () => {
    const { makers } = PictureMakersResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/pictures/makers", headers })).json());
    expect(makers.map((m) => [m.id, m.local])).toEqual([[SD, true], [FLUX, false], ["cloudflare:@cf/stabilityai/stable-diffusion-xl-base-1.0", false], [CUSTOM, false]]);
    const none = new ImageService(loadConfig({ NODE_ENV: "test" } as NodeJS.ProcessEnv), (async () => Promise.reject(new Error("refused"))) as typeof fetch);
    expect(await none.makers()).toEqual([]);
  });

  it("puts the words and the picture in the chat, titled, without needing a vision model after", async () => {
    const id = await newChat();
    expect((await make(id, { prompt: "A red kite", maker: FLUX })).statusCode).toBe(201);
    expect(seen.at(-1)).toMatchObject({ url: expect.stringContaining("/accounts/acc/ai/run/@cf/black-forest-labs/flux-1-schnell"), auth: "Bearer cf-token", body: { prompt: "A red kite" } });
    const d = await detail(id);
    expect(d.conversation.title).toContain("A red kite");
    expect(d.messages.map((m) => [m.role, m.images])).toEqual([["user", null], ["assistant", [`data:image/png;base64,${PNG}`]]]);
    expect(d.messages[1]?.modelRef).toBe(FLUX);
  });

  it("asks each service in its own way", async () => {
    const id = await newChat();
    await make(id, { prompt: "wide", maker: SD, shape: "wide" });
    expect(seen.at(-1)).toMatchObject({ url: "http://127.0.0.1:7860/sdapi/v1/txt2img", body: { width: 768, height: 512, override_settings: { sd_model_checkpoint: "dreamshaper_8.safetensors [abc]" } } });
    await make(id, { prompt: "bluer", maker: SD, source: `data:image/png;base64,${PNG}` });
    expect(seen.at(-1)).toMatchObject({ url: "http://127.0.0.1:7860/sdapi/v1/img2img", body: { init_images: [PNG] } });
    expect((await detail(id)).messages.at(-1)?.content).toBe("Here is the changed picture.");
    // A link in the answer is fetched, without the key.
    expect((await make(id, { prompt: "tall", maker: CUSTOM, shape: "tall" })).statusCode).toBe(201);
    expect(seen.at(-2)).toMatchObject({ url: "https://img.example/v1/images/generations", auth: "Bearer sk", body: { model: "gpt-image-1", size: "1024x1536" } });
    expect(seen.at(-1)).toMatchObject({ url: "https://cdn.example/p.png", auth: null });
    await make(id, { prompt: "bluer", maker: CUSTOM, source: `data:image/png;base64,${PNG}` });
    expect(seen.at(-2)?.url).toBe("https://img.example/v1/images/edits");
    expect(seen.at(-2)?.body).toBeInstanceOf(FormData);
  });

  it("stores nothing when no picture was made, and says why", async () => {
    const id = await newChat();
    const fails = async (reply: () => Response, words: RegExp) => {
      answer = reply;
      const res = await make(id, { prompt: "x", maker: FLUX });
      answer = null;
      expect(res.statusCode).toBe(502);
      expect(res.json().error.message).toMatch(words);
    };
    await fails(() => json({ errors: [{ message: "NSFW content" }] }, 400), /NSFW content/);
    await fails(() => json({}, 401), /key/);
    await fails(() => json({}, 429), /limit/);
    await fails(() => json({ result: { image: Buffer.from("<html>").toString("base64") } }), /isn't a picture/);
    expect((await make(id, { prompt: "x", maker: "cloudflare:other" })).statusCode).toBe(404);
    expect((await make(id, { prompt: "x", maker: FLUX, source: `data:image/png;base64,${PNG}` })).statusCode).toBe(400);
    expect((await detail(id)).messages).toEqual([]);
  });

  it("serves apps through the gateway, holding keys to free makers unless paid is allowed", async () => {
    const key = async (allowPaid: boolean) => (await ctx.app.inject({ method: "POST", url: "/v1/api-keys", headers, payload: { name: `k${allowPaid}`, allowPaid } })).json().key as string;
    const ask = (secret: string, payload: object) => ctx.app.inject({ method: "POST", url: "/openai/v1/images/generations", headers: { authorization: `Bearer ${secret}` }, payload });
    const [free, paid] = [await key(false), await key(true)];
    const local = await ask(free, { model: SD, prompt: "hi", size: "1792x1024" });
    expect(local.statusCode, local.body).toBe(200);
    expect(local.json().data).toEqual([{ b64_json: PNG }]);
    expect(seen.at(-1)?.body).toMatchObject({ width: 768, height: 512 });
    expect((await ask(free, { model: FLUX, prompt: "hi" })).statusCode).toBe(403);
    expect((await ask(paid, { model: FLUX, prompt: "hi" })).statusCode).toBe(200);
    expect((await ask(paid, { model: "auto", prompt: "hi" })).statusCode).toBe(404);
    expect((await ask(paid, { model: FLUX, prompt: "hi", n: 3 })).statusCode).toBe(400);
    expect((await ask("pv_live_nope", { model: FLUX, prompt: "hi" })).statusCode).toBe(401);
  });
});
