import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Connection } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { ToolCards } from "../chat/ToolCards";
import { Accounts } from "./Accounts";

afterEach(() => vi.restoreAllMocks());
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Accounts />
    </QueryClientProvider>,
  );

it("connects Gmail with an app password, shows why a sign-in failed, and disconnects after a second click", async () => {
  let saved: Connection[] = [];
  const sent: unknown[] = [];
  let fail = true;
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === "DELETE") return void (saved = []);
    if (init?.method === "POST") {
      sent.push(init.body);
      if (fail) throw new Error("imap.gmail.com refused the password");
      saved = [{ id: "con_1", kind: "email", name: "Ada", detail: "ada@gmail.com", createdAt: "2026-12-21T00:00:00Z" }];
      return { connection: saved[0] };
    }
    return { connections: saved, available: true };
  }) as typeof sessionActions.request);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Add email" }));
  const form = within(await screen.findByRole("dialog", { name: "Add email" }));
  fireEvent.change(form.getByLabelText(/Your name/), { target: { value: "Ada" } });
  fireEvent.change(form.getByLabelText("Email address"), { target: { value: "ada@gmail.com" } });
  const password = form.getByLabelText("App password") as HTMLInputElement;
  expect(password.type).toBe("password");
  fireEvent.change(password, { target: { value: "abcd efgh" } });
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  expect((await form.findByRole("alert")).textContent).toContain("refused the password");
  fail = false;
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("ada@gmail.com")).toBeTruthy();
  expect(sent[1]).toEqual({ kind: "email", name: "Ada", email: "ada@gmail.com", password: "abcdefgh", imapHost: "imap.gmail.com", smtpHost: "smtp.gmail.com", smtpPort: 465 });
  fireEvent.click(screen.getByRole("button", { name: "Disconnect Ada" }));
  expect(saved).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Disconnect Ada" }));
  await waitFor(() => expect(screen.queryByText("ada@gmail.com")).toBeNull());
});

it("shows the whole email before the user approves it", () => {
  const decide = vi.fn();
  const args = JSON.stringify({ to: ["cy@example.com", "bo@example.com"], subject: "Lunch", body: "Line one\nLine two" });
  render(<ToolCards calls={[{ id: "c1", name: "send_email", arguments: args, needsApproval: true, state: "waiting" }]} onDecide={decide} />);
  const letter = screen.getByLabelText("The email");
  expect(letter.textContent).toContain("To: cy@example.com, bo@example.com");
  expect(letter.textContent).toContain("Line one\nLine two");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(decide).toHaveBeenCalledWith([{ id: "c1", approve: true }]);
});

it("connects GitHub with only a token", async () => {
  const sent: unknown[] = [];
  const github: Connection = { id: "con_2", kind: "github", name: "GitHub", detail: "ada", createdAt: "2026-12-21T00:00:00Z" };
  vi.spyOn(sessionActions, "request").mockImplementation((async (_url: string, init?: { body?: unknown }) => {
    if (init) return sent.push(init.body), { connection: github };
    return { connections: sent.length ? [github] : [], available: true };
  }) as typeof sessionActions.request);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Add GitHub" }));
  const form = within(await screen.findByRole("dialog", { name: "Add GitHub" }));
  fireEvent.change(form.getByLabelText("Access token"), { target: { value: " github_pat_x " } });
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("ada")).toBeTruthy();
  expect(sent).toEqual([{ kind: "github", token: "github_pat_x" }]);
  expect(screen.queryByRole("button", { name: "Add GitHub" })).toBeNull();
});
