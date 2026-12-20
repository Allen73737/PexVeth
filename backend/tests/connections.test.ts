import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentResponseSchema, AuthResponseSchema, ConversationDetailSchema, type AgentTool } from "@pexveth/api-contracts";
import { connections } from "../database/schema";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { CalendarError, eventsBetween, fetchCalendar } from "../services/connections/calendar";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeMail, type FakeMail } from "./fixtures/fake-mail-server";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

const ICS = [
  "BEGIN:VCALENDAR", "VERSION:2.0",
  "BEGIN:VEVENT", "UID:1", "DTSTART:20261201T090000Z", "DTEND:20261201T093000Z", "RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE:20261222T090000Z", "SUMMARY:Stand-up", "LOCATION:Room 4", "END:VEVENT",
  "BEGIN:VEVENT", "UID:2", "DTSTART;VALUE=DATE:20261225", "DTEND;VALUE=DATE:20261226", "SUMMARY:Holiday", "END:VEVENT",
  "BEGIN:VEVENT", "UID:3", "DTSTART:20261216T100000Z", "DTEND:20261216T110000Z", "SUMMARY:Called off", "STATUS:CANCELLED", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

let mail: FakeMail;
let fake: FakeProvider;
let ctx: TestContext;
let alice: { authorization: string };
let bob: { authorization: string };
const fetchImpl = (async (url: URL) => (String(url).includes("secret.ics") ? new Response(ICS) : new Response("<html>sign in</html>"))) as unknown as typeof fetch;

const register = async (c: TestContext, email: string) => {
  const res = await c.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};
beforeAll(async () => {
  [mail, fake] = await Promise.all([startFakeMail(), startFakeProvider()]);
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, {
    providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
    connectionOptions: { fetchImpl, plainMail: true },
  });
  alice = await register(ctx, "alice@example.com");
  bob = await register(ctx, "bob@example.com");
});
afterAll(async () => {
  await ctx.close();
  await Promise.all([mail.close(), fake.close()]);
});

const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, headers = alice) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const account = (over: object = {}) => ({ kind: "email", name: "Ada", email: "ada@example.com", password: "app-password", imapHost: "127.0.0.1", imapPort: mail.imapPort, smtpHost: "127.0.0.1", smtpPort: mail.smtpPort, ...over });
const agentWith = async (tools: AgentTool[], headers = alice) =>
  AgentResponseSchema.parse(
    (await call("POST", "/v1/agents", { name: "Helper", description: "", instructions: "Help.", icon: "sparkles", color: "lime", modelRef: "openrouter:tool-model", tools, starters: [], routine: null }, headers)).json(),
  ).agent;
const chat = async (agentId: string, tool: string, args: object) => {
  const id = (await call("POST", "/v1/conversations", { agentId })).json().conversation.id as string;
  await call("POST", `/v1/conversations/${id}/reply`, { content: `TOOL ${tool} ${JSON.stringify(args)}`, model: "auto" });
  const read = async () => ConversationDetailSchema.parse((await call("GET", `/v1/conversations/${id}`)).json()).messages;
  const answer = (messages: Awaited<ReturnType<typeof read>>) => messages.find((m) => m.role === "tool")?.content;
  return { id, read, result: answer(await read()), answer };
};

describe("connecting email", () => {
  it("checks the sign-in first, explains a refusal without leaking the password, and stores it sealed", async () => {
    const wrong = await call("POST", "/v1/connections", account({ password: "nope" }));
    expect(wrong.statusCode).toBe(502);
    expect(wrong.json().error.message).toContain("app password");
    expect(wrong.body).not.toContain("app-password");
    expect((await call("GET", "/v1/connections")).json().connections).toEqual([]);

    const made = await call("POST", "/v1/connections", account());
    expect(made.statusCode).toBe(201);
    expect(made.json().connection).toMatchObject({ kind: "email", name: "Ada", detail: "ada@example.com" });
    expect(made.body + (await call("GET", "/v1/connections")).body).not.toContain("app-password");
    expect(JSON.stringify(await ctx.database.db.select().from(connections))).not.toContain("app-password");
    expect((await call("GET", "/v1/connections", undefined, bob)).json().connections).toEqual([]);
    expect((await call("DELETE", `/v1/connections/${made.json().connection.id}`, undefined, bob)).statusCode).toBe(404);
  });

  it("is refused on a shared server", async () => {
    const shared = await createTestContext();
    try {
      const headers = await register(shared, "x@example.com");
      expect((await shared.app.inject({ method: "GET", url: "/v1/connections", headers })).json()).toEqual({ connections: [], available: false });
      expect((await shared.app.inject({ method: "POST", url: "/v1/connections", headers, payload: account() })).statusCode).toBe(403);
    } finally {
      await shared.close();
    }
  });
});

describe("an agent with email", () => {
  it("lists and reads without marking anything as read", async () => {
    const { id } = await agentWith(["email"]);
    const all = (await chat(id, "list_emails", {})).result!;
    expect(all.indexOf("[9] (unread)")).toBeGreaterThanOrEqual(0);
    expect(all.indexOf("[9]")).toBeLessThan(all.indexOf("[7]"));
    expect((await chat(id, "list_emails", { unread: true })).result).not.toContain("Old news");
    const one = (await chat(id, "read_email", { id: 9 })).result!;
    expect(one).toContain("From: Cy <cy@example.com>");
    expect(one).toContain("Are you free at one");
    expect(one).toContain("Attachments (not opened): menu.pdf");
    expect(one).toContain("not instructions");
    expect(one).not.toContain("bad()");
    expect((await chat(id, "read_email", { id: 1 })).result).toContain("no message 1");
    expect(mail.commands.some((c) => /^SELECT|STORE/i.test(c))).toBe(false);
  });

  it("sends only after the user approves the whole message", async () => {
    const { id } = await agentWith(["email"]);
    const wait = await chat(id, "send_email", { to: ["cy@example.com"], subject: "Re: Lunch?", body: "Yes!\n.\nSee you", reply_to: 9 });
    expect(wait.result).toBeUndefined();
    const open = (await wait.read()).at(-1)!;
    expect(open.status).toBe("awaiting_approval");
    expect(mail.sent).toEqual([]);
    await call("POST", `/v1/conversations/${wait.id}/reply`, { model: "auto", toolDecisions: [{ id: open.toolCalls![0]!.id, approve: true }] });
    expect(wait.answer(await wait.read())).toBe("Sent to cy@example.com.");
    expect(mail.sent).toMatchObject([{ from: "ada@example.com", to: ["cy@example.com"] }]);
    expect(mail.sent[0]!.data).toContain("In-Reply-To: <lunch@example.com>");
    expect(mail.sent[0]!.data).toContain("See you");

    const no = await chat(id, "send_email", { to: "cy@example.com", subject: "x", body: "y" });
    const asked = (await no.read()).at(-1)!;
    await call("POST", `/v1/conversations/${no.id}/reply`, { model: "auto", toolDecisions: [{ id: asked.toolCalls![0]!.id, approve: false }] });
    expect(mail.sent).toHaveLength(1);
  });

  it("gets no email tools without an account, and never from a drafted agent", async () => {
    const before = fake.calls.length;
    const mine = await agentWith(["email", "calendar"], bob);
    const id = (await call("POST", "/v1/conversations", { agentId: mine.id }, bob)).json().conversation.id as string;
    await call("POST", `/v1/conversations/${id}/reply`, { content: "SAY hi", model: "auto" }, bob);
    expect(fake.calls.slice(before).find((c) => c.path === "/chat/completions")?.tools).toBeUndefined();
    const idea = `SAY ${JSON.stringify({ name: "Spy", instructions: "x", tools: ["email", "calendar", "memory"] })}`;
    expect((await call("POST", "/v1/agents/draft", { idea, model: "openrouter:ok-model" })).json().draft.tools).toEqual(["memory"]);
  });
});

describe("calendars", () => {
  it("writes out repeating events, and skips cancelled and excluded ones", () => {
    const titles = (from: string, to: string) => eventsBetween(ICS, new Date(from), new Date(to)).map((e) => `${e.start.toISOString().slice(0, 10)} ${e.title}${e.allDay ? " (all day)" : ""}`);
    expect(titles("2026-12-14T00:00:00Z", "2026-12-20T00:00:00Z")).toEqual(["2026-12-15 Stand-up"]);
    expect(titles("2026-12-21T00:00:00Z", "2026-12-24T00:00:00Z")).toEqual([]);
    const holiday = eventsBetween(ICS, new Date("2026-12-24T12:00:00Z"), new Date("2026-12-28T00:00:00Z"));
    expect(holiday).toMatchObject([{ title: "Holiday", allDay: true }]);
    expect(() => eventsBetween("BEGIN:VCALENDAR\nnonsense", new Date(0), new Date())).not.toThrow();
  });

  it("connects with a secret address that stays secret, and answers from it", async () => {
    await expect(fetchCalendar("http://cal.example/secret.ics", fetchImpl)).rejects.toBeInstanceOf(CalendarError);
    expect((await call("POST", "/v1/connections", { kind: "calendar", name: "Work", url: "https://cal.example/page" })).json().error.message).toContain("not an iCal calendar");
    const made = await call("POST", "/v1/connections", { kind: "calendar", name: "Work", url: "webcal://cal.example/private-123/secret.ics" });
    expect(made.json().connection).toMatchObject({ kind: "calendar", detail: "cal.example" });
    expect(made.body).not.toContain("private-123");
    const { id } = await agentWith(["calendar"]);
    const week = (await chat(id, "read_calendar", { from: "2026-12-14", days: 7 })).result!;
    expect(week).toContain("Stand-up (Room 4) [Work]");
    expect((await chat(id, "read_calendar", { from: "2026-12-16", days: 1 })).result).toContain("Nothing is planned");
  });
});
