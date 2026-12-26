import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserAction, BrowserStatus } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { ToolCards } from "../chat/ToolCards";
import { AgentBrowser } from "../integrations/AgentBrowser";
import { WebsiteSteps } from "./WebsiteSteps";

afterEach(() => vi.restoreAllMocks());

const closed: BrowserStatus = { available: true, browser: "Microsoft Edge", running: false, url: null, sites: [], recording: null };
const done: BrowserAction[] = [
  { do: "open", url: "https://shop.example/" },
  { do: "type", target: { css: "#q", kind: "field", name: "Search" }, text: "lamp", enter: true },
  { do: "click", target: { css: "a", kind: "link", name: "Red lamp" } },
];

function mock(start: BrowserStatus) {
  let state = start;
  const calls: [string, string, unknown][] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: { url: string; record?: boolean } }) => {
    if (init) calls.push([init.method!, url, init.body]);
    if (url === "/v1/browser/recorded") return (state = { ...state, recording: null }), { actions: done };
    if (init?.method === "POST" && url === "/v1/browser") state = { ...state, running: true, recording: init.body!.record ? done.slice(0, 1) : null };
    if (init?.method === "DELETE") state = closed;
    return state;
  }) as typeof sessionActions.request);
  return calls;
}
const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

it("records a task in the browser, then lets the user change what was recorded", async () => {
  const calls = mock(closed);
  let now: BrowserAction[] = [];
  function Step() {
    const [actions, setActions] = useState<BrowserAction[]>([]);
    now = actions;
    return <WebsiteSteps actions={actions} onChange={setActions} />;
  }
  show(<Step />);
  const record = screen.getByRole("button", { name: "Record" });
  fireEvent.change(screen.getByLabelText("Website to start on"), { target: { value: "shop.example" } });
  await waitFor(() => expect(record.hasAttribute("disabled")).toBe(false));
  fireEvent.click(record);
  const live = within(await screen.findByRole("group", { name: "Recording" }));
  expect(live.getByText("Open https://shop.example/")).toBeTruthy();
  fireEvent.click(live.getByRole("button", { name: "Choose text to read" }));
  await live.findByText(/Now click the text/);
  fireEvent.click(live.getByRole("button", { name: "Stop and keep" }));

  expect(await screen.findByText("Press the link “Red lamp”")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Text 2"), { target: { value: "{{trigger.what}}" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove 3" }));
  fireEvent.click(screen.getByRole("button", { name: "Read the page at the end" }));
  fireEvent.click(screen.getByRole("button", { name: "Read the page at the end" }));
  fireEvent.change(screen.getByLabelText("Name 4"), { target: { value: "The Price" } });
  expect(now).toMatchObject([{ do: "open" }, { do: "type", text: "{{trigger.what}}", enter: true }, { do: "read", as: "page" }, { do: "read", as: "the_price" }]);
  expect(calls.map(([m, u]) => `${m} ${u}`)).toEqual(["POST /v1/browser", "POST /v1/browser/pick", "POST /v1/browser/recorded"]);
});

it("opens the agents' browser, lists what agents may use, and forgets it after a second click", async () => {
  const calls = mock({ ...closed, running: true, sites: ["shop.example"] });
  show(<AgentBrowser />);
  expect(await screen.findByText(/agents may use: shop\.example/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: /Forget its sign-ins/ }));
  expect(calls).toHaveLength(1);
  await waitFor(() => expect(screen.getByRole("button", { name: /Sign out everywhere/ }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: /Sign out everywhere/ }));
  await waitFor(() => expect(calls.at(-1)?.[1]).toBe("/v1/browser?data=true"));
  await waitFor(() => expect(screen.queryByText(/agents may use/)).toBeNull());
});

it("says what is missing instead of offering a button that can't work", async () => {
  mock({ ...closed, browser: null });
  show(<AgentBrowser />);
  expect(await screen.findByText(/Install Microsoft Edge or Google Chrome/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("says on the approval card what a numbered press means", () => {
  render(<ToolCards calls={[{ id: "1", name: "browser_click", arguments: '{"ref":12}', needsApproval: true, summary: "Press “Buy now” on shop.example", state: "waiting" }]} onDecide={() => {}} />);
  expect(screen.getByText("Press “Buy now” on shop.example")).toBeTruthy();
  expect(screen.getByText(/happens on the website as you/)).toBeTruthy();
});
