import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { LabAnswer, LabRun, LabSet, ModelSummary } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { LabPanel } from "./Lab";

afterEach(() => vi.restoreAllMocks());
const model = (ref: string, name: string, freeTier: boolean): ModelSummary => ({ ref, provider: "p", providerName: "P", locality: "cloud", providerModelId: ref.slice(2), displayName: name, capabilities: [], contextWindow: null, freeTier, pricing: null });
const answer = (m: string, score: number, latencyMs: number, costMicros: number | null): LabAnswer => ({ model: m, caseId: "c", try: 1, text: `Answer of ${m}`, score, why: "Clear.", error: null, latencyMs, outputTokens: 5, costMicros });

it("writes a test, runs it on chosen models, shows the standings and saves them as an alias", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let sets: LabSet[] = [];
  let runs: LabRun[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (init?.body) calls.push({ url, body: init.body });
    if (url === "/v1/models") return { models: [model("p:free", "Free One", true), model("p:paid", "Paid One", false)] };
    if (url === "/v1/lab/sets" && init?.method === "POST") {
      sets = [{ ...(init.body as unknown as LabSet), id: "lbs_1", updatedAt: "2026-12-26T00:00:00Z" }];
      return { set: sets[0] };
    }
    if (url === "/v1/lab/sets") return { sets };
    if (url === "/v1/lab/sets/lbs_1/runs" && init?.method === "POST") {
      const cases = sets[0]!.cases.map((c) => ({ ...c, id: "c" }));
      const run: LabRun = { id: "lbr_1", setId: "lbs_1", status: "running", models: ["p:free", "p:paid"], judge: "p:paid", tries: 1, cases, answers: [answer("p:free", 0.5, 800, 0)], startedAt: "2026-12-26T00:00:00Z", finishedAt: null };
      runs = [run];
      return { run };
    }
    if (url === "/v1/lab/sets/lbs_1/runs") {
      const now = runs;
      // Finished by the next look.
      runs = runs.map((r) => ({ ...r, status: "done", answers: [answer("p:free", 0.5, 800, 0), answer("p:paid", 0.9, 2100, 420)] }));
      return { runs: now };
    }
    return {};
  }) as typeof sessionActions.request);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LabPanel />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole("button", { name: "New test" }));
  const dialog = await screen.findByRole("dialog", { name: "New test" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Refund replies!" } });
  fireEvent.change(within(dialog).getByLabelText("Prompt 1"), { target: { value: "Reply to this customer" } });
  expect((within(dialog).getByRole("button", { name: "Save test" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(within(dialog).getByLabelText("A good answer… (prompt 1)"), { target: { value: "Offers a refund" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save test" }));

  fireEvent.click(await screen.findByRole("button", { name: /Free One/ }));
  fireEvent.click(screen.getByRole("button", { name: /Paid One/ }));
  expect((screen.getByRole("button", { name: "Run test" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Marked by"), { target: { value: "p:paid" } });
  // Two models, one prompt, and a mark for each answer.
  expect(screen.getByText(/4 requests in all/).textContent).toContain("Paid One");
  fireEvent.click(screen.getByRole("button", { name: "Run test" }));
  expect(await screen.findByText(/1 of 2 answers in/)).toBeTruthy();
  expect(calls.find((c) => c.url.endsWith("/runs"))?.body).toEqual({ models: ["p:free", "p:paid"], tries: 1, judge: "p:paid" });

  await screen.findByText(/^2 answers/, {}, { timeout: 4_000 });
  const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1).map((r) => [...r.querySelectorAll("td")].slice(0, 4).map((c) => c.textContent));
  expect(rows).toEqual([["Paid One", "90%", "2.1 s", "$0.00042"], ["Free One", "50%", "0.8 s", "Free"]]);
  fireEvent.click(screen.getAllByRole("button", { name: "Answers" })[0]!);
  expect(screen.getByText("Answer of p:paid")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Save the order as an alias" }));
  expect((screen.getByLabelText("Alias name") as HTMLInputElement).value).toBe("refund-replies");
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(calls.find((c) => c.url === "/v1/model-aliases")?.body).toMatchObject({ name: "refund-replies", models: ["p:paid", "p:free"] }));
});
