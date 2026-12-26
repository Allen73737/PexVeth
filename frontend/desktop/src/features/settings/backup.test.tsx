import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { useNotifications } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { AuthDialog } from "../account/AuthDialog";
import { RecoveryPanel } from "../account/Security";
import { BackupSettings } from "./BackupSettings";

afterEach(() => {
  vi.restoreAllMocks();
  useNotifications.setState({ items: [] });
});
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

function serve(answers: Record<string, unknown>) {
  const calls: { key: string; body?: unknown }[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    calls.push({ key, body: init?.body });
    return answers[key];
  }) as typeof sessionActions.request);
  return calls;
}
const file = { name: "PexVeth-0a1b2c3d-20261226-100000.pvbackup", bytes: 2048, at: "2026-12-26T10:00:00.000Z" };

it("turns on backups, backs up at once, and shows the contents before restoring", async () => {
  const calls = serve({
    "GET /v1/backup": { available: true, settings: null, files: [] },
    "PUT /v1/backup": {},
    "POST /v1/backup/run": { file },
    "POST /v1/backup/files": { files: [file] },
    "POST /v1/backup/preview": { at: file.at, chats: 3, messages: 9, projects: 1, agents: 0, skills: 0, memories: 0, workflows: 2, aliases: 0 },
    "POST /v1/backup/restore": { added: 2, updated: 0 },
  });
  render(<QueryClientProvider client={new QueryClient()}><BackupSettings /></QueryClientProvider>);
  await screen.findByLabelText("Backup folder");
  type("Backup folder", "D:\\Backups");
  type("Passphrase", "long enough phrase");
  type("Passphrase again", "different phrase!!");
  expect(screen.getByRole("button", { name: "Turn on backups" }).hasAttribute("disabled")).toBe(true);
  type("Passphrase again", "long enough phrase");
  click("Turn on backups");
  await waitFor(() => expect(calls.some((c) => c.key === "POST /v1/backup/run")).toBe(true));
  expect(calls.find((c) => c.key === "PUT /v1/backup")?.body).toEqual({ folder: "D:\\Backups", auto: true, keep: 14, passphrase: "long enough phrase" });

  type("Look in another folder", "E:\\Old");
  click("Find backups");
  fireEvent.change(await screen.findByLabelText("Backup"), { target: { value: file.name } });
  type("Its passphrase", "long enough phrase");
  expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  click("See what's in it");
  expect(await screen.findByText(/3 chats, 1 project, 2 workflows \(restored switched off\)/)).toBeTruthy();
  click("Restore");
  await waitFor(() => expect(calls.find((c) => c.key === "POST /v1/backup/restore")?.body).toEqual({ folder: "E:\\Old", name: file.name, passphrase: "long enough phrase" }));
  await waitFor(() => expect(useNotifications.getState().items.map((n) => n.description)).toContain("2 added, 0 updated."));
});

it("shows new recovery codes once, and uses one to set a new password", async () => {
  serve({ "GET /v1/auth/recovery": { remaining: 0, createdAt: null }, "POST /v1/auth/recovery": { codes: ["AAAA-BBBB-CCCC-DDDD"] } });
  const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RecoveryPanel email="a@b.c" /></QueryClientProvider>);
  expect(await screen.findByText(/You have no recovery codes/)).toBeTruthy();
  type("Your password, to make codes", "my password");
  click("Make recovery codes");
  expect(await screen.findByText("AAAA-BBBB-CCCC-DDDD")).toBeTruthy();
  click("I've saved them");
  await waitFor(() => expect(screen.queryByText("AAAA-BBBB-CCCC-DDDD")).toBeNull());
  unmount();

  const recover = vi.spyOn(sessionActions, "recover").mockResolvedValue();
  const close = vi.fn();
  render(<AuthDialog open mode="sign_in" onClose={close} />);
  click("Forgot your password?");
  type("Email", "a@b.c");
  type("Recovery code", "AAAA-BBBB-CCCC-DDDD");
  type("New password", "a brand new one");
  click("Set password and sign in");
  await waitFor(() => expect(recover).toHaveBeenCalledWith("a@b.c", "AAAA-BBBB-CCCC-DDDD", "a brand new one"));
  await waitFor(() => expect(close).toHaveBeenCalled());
});
