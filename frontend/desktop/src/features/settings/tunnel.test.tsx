import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { sessionActions } from "../../stores/session";
import { TunnelPanel } from "./TunnelPanel";

afterEach(() => vi.restoreAllMocks());
const off = { available: true, installed: true, state: "off", url: null, phoneUrl: null, webhooks: false, error: null };
const on = { ...off, state: "on", url: "https://abc.trycloudflare.com", phoneUrl: "https://abc.trycloudflare.com/companion#k=SECRETKEY" };

const show = (initial: object) => {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  let current = initial;
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body });
    if (url === "/v1/tunnel" && method === "POST") current = { ...on, webhooks: (init!.body as { webhooks: boolean }).webhooks };
    if (url === "/v1/tunnel" && method === "DELETE") current = off;
    if (url === "/v1/device-sync/pair-code") return { code: "PV-ABCD-2345", expiresAt: "", companionPath: "" };
    return current;
  }) as typeof sessionActions.request);
  render(<QueryClientProvider client={new QueryClient()}><TunnelPanel /></QueryClientProvider>);
  return calls;
};

it("turns on with webhooks if asked, shows a QR code holding the key and a pairing code, and turns off", async () => {
  const calls = show(off);
  fireEvent.click(await screen.findByLabelText(/start my workflows' webhooks/));
  fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/tunnel", method: "POST", body: { webhooks: true } }));
  const qr = (await screen.findByRole("img", { name: /QR code/ })) as HTMLImageElement;
  expect(qr.src.startsWith("data:image/svg+xml")).toBe(true);
  expect(screen.getByText(/Workflow webhooks work/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Make a pairing code" }));
  expect(await screen.findByText(/Code PV-ABCD-2345 works once/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/tunnel", method: "DELETE", body: undefined }));
  expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
});

it("explains how to install cloudflared when it's missing", async () => {
  show({ ...off, installed: false });
  expect(await screen.findByText("winget install --id Cloudflare.cloudflared")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
});
