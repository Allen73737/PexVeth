import type { PictureMaker, PictureShape } from "@pexveth/api-contracts";
import type { Config } from "../../core/config";
import { AppError } from "../../core/errors";

/** A slow PC can take minutes for one picture. */
const LOCAL_TIMEOUT_MS = 10 * 60_000;
const CLOUD_TIMEOUT_MS = 2 * 60_000;
/** What a chat message can hold (CHAT_IMAGE_MAX_CHARS), as bytes. */
const MAX_BYTES = 5 * 1024 * 1024;
const LIST_TTL_MS = 30_000;

/** Cloudflare's text-to-image models used here. FLUX makes square pictures only. */
const CLOUDFLARE = [
  { model: "@cf/black-forest-labs/flux-1-schnell", name: "FLUX.1 schnell", shapes: false },
  { model: "@cf/stabilityai/stable-diffusion-xl-base-1.0", name: "Stable Diffusion XL", shapes: true },
];

export interface PictureJob {
  prompt: string;
  maker: string;
  shape: PictureShape;
  /** data: URL to start from. */
  source?: string | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Makes pictures with what the user has: a Stable Diffusion WebUI on this PC, Cloudflare Workers AI,
 * or a custom OpenAI-compatible endpoint. The maker is always named by the caller, never chosen or
 * replaced on the way, because the last two can cost money (D-045).
 */
export class ImageService {
  private local: { at: number; makers: PictureMaker[] } | null = null;

  constructor(
    private readonly config: Config,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async makers(): Promise<PictureMaker[]> {
    const { config } = this;
    return [
      ...(await this.localMakers()),
      ...(config.CLOUDFLARE_ACCOUNT_ID && config.CLOUDFLARE_API_TOKEN
        ? CLOUDFLARE.map((m) => ({ id: `cloudflare:${m.model}`, name: m.name, provider: "Cloudflare", local: false, edits: false, shapes: m.shapes }))
        : []),
      ...(config.OPENAI_COMPATIBLE_BASE_URL && config.OPENAI_COMPATIBLE_IMAGE_MODEL
        ? [
            {
              id: `openai_compatible:${config.OPENAI_COMPATIBLE_IMAGE_MODEL}`,
              name: config.OPENAI_COMPATIBLE_IMAGE_MODEL,
              provider: config.OPENAI_COMPATIBLE_NAME,
              local: false,
              edits: !/dall-e-3/i.test(config.OPENAI_COMPATIBLE_IMAGE_MODEL),
              shapes: true,
            },
          ]
        : []),
    ];
  }

  /** Models of a Stable Diffusion WebUI (AUTOMATIC1111, Forge) started with --api. None when it isn't running. */
  private async localMakers(): Promise<PictureMaker[]> {
    if (!this.config.LOCAL_PROVIDERS) return [];
    if (this.local && Date.now() - this.local.at < LIST_TTL_MS) return this.local.makers;
    let makers: PictureMaker[] = [];
    try {
      const res = await this.fetchImpl(`${this.sd()}/sdapi/v1/sd-models`, { signal: AbortSignal.timeout(1_500) });
      const list = res.ok ? ((await res.json()) as unknown) : [];
      if (Array.isArray(list)) {
        makers = list
          .map((m) => m as { title?: unknown; model_name?: unknown })
          .filter((m): m is { title: string; model_name?: unknown } => typeof m.title === "string")
          .slice(0, 50)
          .map((m) => ({ id: `sdwebui:${m.title}`, name: typeof m.model_name === "string" ? m.model_name : m.title, provider: "Stable Diffusion on this PC", local: true, edits: true, shapes: true }));
      }
    } catch {
      // Not running, which is the usual case.
    }
    this.local = { at: Date.now(), makers };
    return makers;
  }

  /** Makes one picture and returns it as a data: URL. */
  async make(job: PictureJob): Promise<{ image: string; maker: PictureMaker; latencyMs: number }> {
    const maker = (await this.makers()).find((m) => m.id === job.maker);
    if (!maker) throw new AppError("not_found", "That picture maker isn't available now. Check that it is running, or its key in Settings, Providers and keys.");
    if (job.source && !maker.edits) throw new AppError("validation_failed", `${maker.name} makes pictures only from words. Remove the attached picture or choose another maker.`);
    const started = performance.now();
    const timeout = AbortSignal.timeout(maker.local ? LOCAL_TIMEOUT_MS : CLOUD_TIMEOUT_MS);
    const signal = job.signal ? AbortSignal.any([job.signal, timeout]) : timeout;
    const model = maker.id.slice(maker.id.indexOf(":") + 1);
    try {
      const bytes = maker.local ? await this.sdwebui(model, job, signal) : maker.id.startsWith("cloudflare:") ? await this.cloudflare(model, job, signal) : await this.custom(model, job, signal);
      return { image: toDataUrl(bytes), maker, latencyMs: Math.round(performance.now() - started) };
    } catch (err) {
      if (err instanceof AppError || job.signal?.aborted) throw err;
      throw new AppError("upstream_error", timeout.aborted ? `${maker.provider} took too long to make the picture.` : `Could not reach ${maker.provider}.`);
    }
  }

  private sd(): string {
    return this.config.SD_WEBUI_BASE_URL.replace(/\/+$/, "");
  }

  private async sdwebui(model: string, { prompt, shape, source }: PictureJob, signal: AbortSignal): Promise<Buffer> {
    // Older models are trained at 512 pixels and repeat themselves when asked for more.
    const side = /xl|flux|sd_?3|pony|illustrious/i.test(model) ? 1024 : 512;
    const long = side * 1.5;
    const res = await this.fetchImpl(`${this.sd()}/sdapi/v1/${source ? "img2img" : "txt2img"}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt,
        width: shape === "wide" ? long : side,
        height: shape === "tall" ? long : side,
        override_settings: { sd_model_checkpoint: model },
        ...(source ? { init_images: [source.slice(source.indexOf(",") + 1)], denoising_strength: 0.6 } : {}),
      }),
      signal,
    });
    if (!res.ok) throw await refusal(res, "Stable Diffusion");
    const body = (await res.json()) as { images?: unknown[] };
    return fromBase64(body.images?.[0]);
  }

  private async cloudflare(model: string, { prompt, shape }: PictureJob, signal: AbortSignal): Promise<Buffer> {
    const flux = model.includes("flux");
    const res = await this.fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.config.CLOUDFLARE_ACCOUNT_ID!)}/ai/run/${model}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.config.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(flux ? { prompt: prompt.slice(0, 2048), steps: 6 } : { prompt, width: shape === "wide" ? 1536 : 1024, height: shape === "tall" ? 1536 : 1024 }),
      signal,
    });
    if (!res.ok) throw await refusal(res, "Cloudflare");
    // Some models answer with the picture itself, others with JSON around it.
    if (res.headers.get("content-type")?.startsWith("image/")) return readCapped(res);
    const body = (await res.json()) as { result?: { image?: unknown } };
    return fromBase64(body.result?.image);
  }

  private async custom(model: string, { prompt, shape, source }: PictureJob, signal: AbortSignal): Promise<Buffer> {
    const base = this.config.OPENAI_COMPATIBLE_BASE_URL!.replace(/\/+$/, "");
    const name = this.config.OPENAI_COMPATIBLE_NAME;
    const auth: Record<string, string> = this.config.OPENAI_COMPATIBLE_API_KEY ? { authorization: `Bearer ${this.config.OPENAI_COMPATIBLE_API_KEY}` } : {};
    const long = /dall-e-3/i.test(model) ? 1792 : 1536;
    const size = shape === "wide" ? `${long}x1024` : shape === "tall" ? `1024x${long}` : "1024x1024";
    let request: RequestInit;
    if (source) {
      const type = source.slice(5, source.indexOf(";"));
      const form = new FormData();
      form.set("model", model);
      form.set("prompt", prompt);
      form.set("size", size);
      form.set("image", new Blob([Buffer.from(source.slice(source.indexOf(",") + 1), "base64")], { type }), `picture.${type.split("/")[1]}`);
      request = { headers: auth, body: form };
    } else {
      request = { headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ model, prompt, n: 1, size }) };
    }
    const res = await this.fetchImpl(`${base}/images/${source ? "edits" : "generations"}`, { method: "POST", ...request, signal });
    if (!res.ok) throw await refusal(res, name);
    const first = ((await res.json()) as { data?: { b64_json?: unknown; url?: unknown }[] }).data?.[0];
    if (typeof first?.url === "string" && /^https?:\/\//.test(first.url)) {
      // No key here: the address may belong to another host.
      const picture = await this.fetchImpl(first.url, { signal });
      if (!picture.ok) throw new AppError("upstream_error", `${name} made the picture, but it couldn't be downloaded.`);
      return readCapped(picture);
    }
    return fromBase64(first?.b64_json);
  }
}

/** Turns a refusal into words the user can act on, with the service's own reason when it gives one. */
async function refusal(res: Response, who: string): Promise<AppError> {
  if (res.status === 401 || res.status === 403) return new AppError("upstream_error", `${who} rejected the saved key, or it isn't allowed to make pictures.`);
  if (res.status === 429) return new AppError("upstream_error", `${who}'s limit is reached for now. Try again later.`);
  const body = (await res.json().catch(() => null)) as { error?: { message?: unknown } | string; errors?: { message?: unknown }[]; detail?: unknown } | null;
  const said = [typeof body?.error === "object" ? body.error?.message : body?.error, body?.errors?.[0]?.message, body?.detail].find((m): m is string => typeof m === "string" && m.length > 0);
  return new AppError("upstream_error", `${who} could not make that picture${said ? `: ${said.slice(0, 300)}` : ` (HTTP ${res.status}).`}`);
}

async function readCapped(res: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += (chunk as Uint8Array).length;
    if (size > MAX_BYTES) throw new AppError("upstream_error", "The picture is too large to keep (over 5 MB).");
    chunks.push(chunk as Uint8Array);
  }
  return Buffer.concat(chunks);
}

function fromBase64(value: unknown): Buffer {
  if (typeof value !== "string" || !value) throw new AppError("upstream_error", "The service answered without a picture.");
  return Buffer.from(value.replace(/^data:[^,]*,/, ""), "base64");
}

/** Checks what came back is a picture by its first bytes, whatever the service calls it. */
function toDataUrl(bytes: Buffer): string {
  if (bytes.length > MAX_BYTES) throw new AppError("upstream_error", "The picture is too large to keep (over 5 MB).");
  const type = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    ? "png"
    : bytes[0] === 0xff && bytes[1] === 0xd8
      ? "jpeg"
      : bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"
        ? "webp"
        : null;
  if (!type) throw new AppError("upstream_error", "The service answered with something that isn't a picture.");
  return `data:image/${type};base64,${bytes.toString("base64")}`;
}
