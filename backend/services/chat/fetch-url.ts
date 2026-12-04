import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Fetches a public web page for the `fetch_url` tool (always user-approved). Guards against
 * server-side request forgery: only http(s), only public addresses (checked after DNS and again on
 * every redirect), bounded size and time, and the page is returned as plain text.
 */

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 20_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;

/** True for loopback, private, link-local, CGNAT, multicast and other non-public ranges. */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number, number, number];
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  const v6 = address.toLowerCase();
  if (v6 === "::" || v6 === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateAddress(mapped[1]!);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v6);
}

export class FetchUrlError extends Error {}

async function assertPublic(url: URL, resolve: typeof lookup): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchUrlError("Only http and https links can be fetched");
  if (url.username || url.password) throw new FetchUrlError("Links with credentials are not fetched");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new FetchUrlError("Local network addresses are not fetched");
  const addresses = isIP(host) ? [{ address: host }] : await resolve(host, { all: true }).catch(() => {
    throw new FetchUrlError(`Could not resolve ${host}`);
  });
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new FetchUrlError("Local or private network addresses are not fetched");
  }
}

/** Visible text of an HTML page: drops scripts, styles and tags; keeps the title. */
export function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
  const body = html
    .replace(/<(script|style|noscript|svg|template|title)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return title ? `${title}\n\n${body}` : body;
}

export async function fetchUrl(
  raw: string,
  deps: { fetch?: typeof fetch; resolve?: typeof lookup } = {},
): Promise<{ url: string; status: number; contentType: string; text: string; truncated: boolean }> {
  const doFetch = deps.fetch ?? fetch;
  const resolve = deps.resolve ?? lookup;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchUrlError("That is not a valid link");
  }
  for (let hop = 0; ; hop++) {
    await assertPublic(url, resolve);
    const res = await doFetch(url, {
      redirect: "manual",
      headers: { "user-agent": "PexVeth/0.1 (+https://github.com/Allen73737/PexVeth)", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((err: unknown) => {
      throw new FetchUrlError(err instanceof Error && err.name === "TimeoutError" ? "The site took too long to respond" : "Could not reach the site");
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (hop >= MAX_REDIRECTS) throw new FetchUrlError("Too many redirects");
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!/^(text\/|application\/(json|xml|xhtml))/i.test(contentType)) {
      throw new FetchUrlError(`The link is not a text page (${contentType || "unknown type"})`);
    }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let cut = false;
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      chunks.push(value);
      if (size >= MAX_BYTES) {
        cut = true;
        await reader.cancel();
        break;
      }
    }
    const decoded = new TextDecoder().decode(Buffer.concat(chunks));
    const text = /html|xml/i.test(contentType) ? htmlToText(decoded) : decoded;
    const truncated = cut || text.length > MAX_CHARS;
    return { url: url.toString(), status: res.status, contentType, text: text.slice(0, MAX_CHARS), truncated };
  }
}
