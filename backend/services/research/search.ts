import { z } from "zod";

/** One result from a web search. */
export interface Hit {
  title: string;
  url: string;
  snippet: string;
}

export type Search = ((query: string, signal: AbortSignal) => Promise<Hit[]>) & { engine: string };

export class SearchError extends Error {}

const json = async (res: Response) => {
  if (!res.ok) throw new SearchError(res.status === 401 || res.status === 403 ? "The search service refused the key." : `The search service answered with status ${res.status}.`);
  return res.json() as Promise<unknown>;
};
const clip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 400);

const Brave = z.object({ web: z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), description: z.string().default("") })) }).optional() });
const Tavily = z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), content: z.string().default("") })) });
const Wiki = z.object({ query: z.object({ search: z.array(z.object({ title: z.string(), snippet: z.string().default("") })) }).optional() });

/**
 * The web search the user set up: Brave or Tavily with their own key, otherwise Wikipedia, which needs
 * none. Only the search words are sent.
 */
export function chooseSearch(keys: { brave?: string | undefined; tavily?: string | undefined }, fetchImpl: typeof fetch = fetch): Search {
  const get = (url: string, init: RequestInit, signal: AbortSignal) => fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  if (keys.brave) {
    const key = keys.brave;
    return Object.assign(
      async (q: string, signal: AbortSignal) =>
        (Brave.parse(await json(await get(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q, count: "8" })}`, { headers: { accept: "application/json", "x-subscription-token": key } }, signal))).web?.results ?? []).map((r) => ({
          title: clip(r.title),
          url: r.url,
          snippet: clip(r.description),
        })),
      { engine: "Brave Search" },
    );
  }
  if (keys.tavily) {
    const key = keys.tavily;
    return Object.assign(
      async (q: string, signal: AbortSignal) =>
        Tavily.parse(await json(await get("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ query: q, max_results: 8 }) }, signal))).results.map((r) => ({
          title: clip(r.title),
          url: r.url,
          snippet: clip(r.content),
        })),
      { engine: "Tavily" },
    );
  }
  return Object.assign(
    async (q: string, signal: AbortSignal) =>
      (Wiki.parse(await json(await get(`https://en.wikipedia.org/w/api.php?${new URLSearchParams({ action: "query", list: "search", srsearch: q, srlimit: "5", format: "json", formatversion: "2" })}`, { headers: { "user-agent": "PexVeth/0.1 (+https://github.com/Allen73737/PexVeth)" } }, signal))).query?.search ?? []).map((r) => ({
        title: r.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
        snippet: clip(r.snippet),
      })),
    { engine: "Wikipedia" },
  );
}
