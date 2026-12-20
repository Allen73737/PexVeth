import { z } from "zod";
import { ToolInputError, type ChatTool, type ToolContext } from "../chat/tools";

/**
 * Free, keyless public sources. They run without asking each time because the address is fixed and
 * the user gave the agent this tool: only the search words or the place name leave the PC.
 */
async function getJson(ctx: ToolContext, url: string, params: Record<string, string>): Promise<unknown> {
  const { hostname } = new URL(url);
  const timeout = AbortSignal.timeout(10_000);
  try {
    const res = await (ctx.fetchImpl ?? fetch)(`${url}?${new URLSearchParams(params)}`, {
      redirect: "error",
      headers: { "user-agent": "PexVeth/0.1 (+https://github.com/Allen73737/PexVeth)", accept: "application/json" },
      signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
    });
    if (!res.ok) throw new ToolInputError(`${hostname} answered with status ${res.status}. Try again later.`);
    return await res.json();
  } catch (err) {
    if (err instanceof ToolInputError) throw err;
    throw new ToolInputError(`Could not reach ${hostname}.`);
  }
}

function read<T>(schema: z.ZodType<T>, value: unknown, problem: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ToolInputError(problem);
  return parsed.data;
}

const Pages = z.object({
  query: z.object({ pages: z.array(z.object({ index: z.number(), title: z.string(), extract: z.string().default(""), fullurl: z.string() })) }).optional(),
});

export const wikipediaTool: ChatTool = {
  definition: {
    name: "wikipedia",
    description: "Search Wikipedia and return the introductions of the best matching articles with links. Cite the link for facts you use.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, language: { type: "string", description: "Wikipedia language code, default en" } },
      required: ["query"],
    },
  },
  approval: false,
  describe: (a) => `Look up “${String(a.query ?? "")}” on Wikipedia`,
  async run(args, ctx) {
    const { query, language } = read(
      z.object({ query: z.string().trim().min(1).max(200), language: z.string().regex(/^[a-z]{2,3}$/).default("en") }),
      args,
      "query: 1 to 200 characters; language: a code such as en or hi",
    );
    const data = await getJson(ctx, `https://${language}.wikipedia.org/w/api.php`, {
      action: "query",
      format: "json",
      formatversion: "2",
      generator: "search",
      gsrsearch: query,
      gsrlimit: "4",
      prop: "extracts|info",
      exintro: "1",
      explaintext: "1",
      exlimit: "max",
      exchars: "1200",
      inprop: "url",
    });
    const pages = read(Pages, data, "Wikipedia's answer could not be read.").query?.pages ?? [];
    if (!pages.length) return `Wikipedia has nothing for "${query}".`;
    return pages
      .sort((a, b) => a.index - b.index)
      .map((p) => `## ${p.title}\n${p.fullurl}\n${p.extract}`)
      .join("\n\n");
  },
};

const Places = z.object({
  results: z.array(z.object({ name: z.string(), country: z.string().optional(), admin1: z.string().optional(), latitude: z.number(), longitude: z.number() })).optional(),
});
const Forecast = z.object({
  timezone: z.string(),
  current: z.object({ time: z.string(), temperature_2m: z.number(), apparent_temperature: z.number(), weather_code: z.number(), wind_speed_10m: z.number(), relative_humidity_2m: z.number() }),
  daily: z.object({
    time: z.array(z.string()),
    weather_code: z.array(z.number()),
    temperature_2m_max: z.array(z.number()),
    temperature_2m_min: z.array(z.number()),
    precipitation_probability_max: z.array(z.number().nullable()),
  }),
});

/** WMO weather codes, grouped. */
function sky(code: number | undefined): string {
  if (code === undefined) return "unknown";
  if (code === 0) return "clear";
  if (code <= 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if (code <= 48) return "fog";
  if (code <= 57) return "drizzle";
  if (code <= 67) return "rain";
  if (code <= 77) return "snow";
  if (code <= 82) return "rain showers";
  if (code <= 86) return "snow showers";
  return "thunderstorm";
}

export const weatherTool: ChatTool = {
  definition: {
    name: "weather",
    description: "Current weather and the 7-day forecast for a town or city.",
    parameters: { type: "object", properties: { place: { type: "string", description: "Town or city only, for example Kochi" } }, required: ["place"] },
  },
  approval: false,
  describe: (a) => `Weather in ${String(a.place ?? "")}`,
  async run(args, ctx) {
    const { place } = read(z.object({ place: z.string().trim().min(2).max(100) }), args, "place: a town or city");
    const found = read(Places, await getJson(ctx, "https://geocoding-api.open-meteo.com/v1/search", { name: place, count: "1" }), "The place search could not be read.").results?.[0];
    if (!found) throw new ToolInputError(`No place called "${place}" was found. Try the town name only.`);
    const data = await getJson(ctx, "https://api.open-meteo.com/v1/forecast", {
      latitude: String(found.latitude),
      longitude: String(found.longitude),
      timezone: "auto",
      forecast_days: "7",
      current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    });
    const { current: c, daily: d, timezone } = read(Forecast, data, "The forecast could not be read.");
    return [
      `${[found.name, found.admin1, found.country].filter(Boolean).join(", ")} (${timezone})`,
      `Now (${c.time}): ${sky(c.weather_code)}, ${c.temperature_2m} °C, feels like ${c.apparent_temperature} °C, wind ${c.wind_speed_10m} km/h, humidity ${c.relative_humidity_2m}%`,
      ...d.time.map((day, i) => `${day}: ${sky(d.weather_code[i])}, ${d.temperature_2m_min[i]} to ${d.temperature_2m_max[i]} °C, chance of rain ${d.precipitation_probability_max[i] ?? "unknown"}%`),
      "Source: Open-Meteo.com",
    ].join("\n");
  },
};
