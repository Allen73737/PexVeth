import type { FastifyInstance } from "fastify";
import { API_PATHS } from "@pexveth/api-contracts";

/**
 * An empty page that shows what the desktop app hands it: pages, components and diagrams a model
 * wrote (D-055). It is served from here because the app's own rules, which forbid inline scripts,
 * would also hold for a frame made inside the app. It has no origin, so it can't reach the app, the
 * engine or any storage, and by default nothing on the internet either.
 */
const SHELL = `<!doctype html><meta charset="utf-8"><title>Preview</title><script>
addEventListener("message", function show(e) {
  if (e.source !== parent || !e.data || typeof e.data.html !== "string") return;
  removeEventListener("message", show);
  document.open(); document.write(e.data.html); document.close();
});
parent.postMessage({ preview: "ready" }, "*");
</script>`;

const policy = (net: boolean, parents: string[]) => {
  const web = net ? " https:" : "";
  return [
    "default-src 'none'",
    "sandbox allow-scripts",
    `script-src 'unsafe-inline' 'unsafe-eval'${web}`,
    `style-src 'unsafe-inline'${web}`,
    `img-src data: blob:${web}`,
    `font-src data:${web}`,
    `media-src data: blob:${web}`,
    net ? "connect-src https:" : "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${parents.join(" ")}`,
  ].join("; ");
};

export function registerPreviewRoutes(app: FastifyInstance, parents: string[]): void {
  app.get<{ Querystring: { net?: string } }>(API_PATHS.preview, async (request, reply) =>
    reply
      .header("content-security-policy", policy(request.query.net === "1", parents))
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .type("text/html; charset=utf-8")
      .send(SHELL),
  );
}
