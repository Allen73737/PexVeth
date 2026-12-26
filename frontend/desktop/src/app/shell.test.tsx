import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSession } from "../stores/session";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "../layouts/AppShell";
import { useLayout } from "../stores/layout";
import { scoreCommand } from "../components/CommandPalette";

function renderShell() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppShell />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useLayout.setState({ activeWorkspace: "chat", theme: "dark", paletteOpen: false, welcomed: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
});

describe("AppShell", () => {
  it("renders all 8 workspaces in the main navigation", () => {
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    for (const label of ["Chat", "Studio", "API", "Projects", "Agents", "Extensions", "Integrations", "Settings"]) {
      expect(nav.querySelector(`[aria-label="${label}"]`), label).not.toBeNull();
    }
  });

  it("marks the active workspace and switches on click", async () => {
    renderShell();
    expect(screen.getByRole("button", { name: "Chat" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "Studio" }));
    expect(screen.getByRole("button", { name: "Studio" }).getAttribute("aria-current")).toBe("page");
    // Outside the desktop app, Studio explains that it needs native file access.
    expect(await screen.findByRole("heading", { name: "Studio runs in the desktop app" }, { timeout: 30_000 })).toBeDefined();
  });

  it("switches workspace with Ctrl+<n>", async () => {
    useSession.setState({ status: "signed_out" });
    renderShell();
    act(() => {
      fireEvent.keyDown(window, { key: "3", ctrlKey: true });
    });
    expect(useLayout.getState().activeWorkspace).toBe("api");
    // Signed out, the API workspace asks for an account before showing keys.
    expect(await screen.findByText("Sign in to use the PexVeth API", undefined, { timeout: 10_000 })).toBeDefined();
  });

  it("shows the backend as offline when it is unreachable (no fake success)", async () => {
    renderShell();
    await waitFor(() => expect(screen.getByText("Backend: offline")).toBeDefined());
  });

  it("applies the theme to <html>", () => {
    renderShell();
    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(useLayout.getState().theme).toBe("light");
  });

  it("opens every platform workspace as a real page (no placeholders left)", async () => {
    useSession.setState({ status: "signed_out" });
    useLayout.setState({ activeWorkspace: "extensions" });
    renderShell();
    expect(await screen.findByText("Sign in to build your skill library", undefined, { timeout: 10_000 })).toBeDefined();
    expect(screen.queryByText("Not available in this build yet.")).toBeNull();
  });
});

describe("Command palette", () => {
  it("opens with Ctrl+K, filters, and runs the selected command with Enter", async () => {
    renderShell();
    act(() => {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "integr" } });
    const options = screen.getAllByRole("option");
    expect(options[0]?.textContent).toContain("Go to Integrations");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useLayout.getState().activeWorkspace).toBe("integrations");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows an empty state when nothing matches", async () => {
    renderShell();
    act(() => useLayout.getState().setPaletteOpen(true));
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "zzzzqqq" } });
    expect(screen.getByText("No matching commands")).toBeDefined();
  });

  it("ranks prefix matches above subsequence matches", () => {
    expect(scoreCommand("go", "Go to Chat")).toBeGreaterThan(scoreCommand("gc", "Go to Chat"));
    expect(scoreCommand("chat", "Go to Chat")).toBeGreaterThan(0);
    expect(scoreCommand("xyz", "Go to Chat")).toBe(0);
  });
});

describe("Settings", () => {
  it("changes theme through the Appearance radio group", async () => {
    useLayout.setState({ activeWorkspace: "settings" });
    renderShell();
    fireEvent.click(await screen.findByRole("radio", { name: "Match system" }));
    expect(useLayout.getState().theme).toBe("system");
    expect(screen.getByRole("radio", { name: "Match system" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("Accessibility landmarks", () => {
  it("offers a skip link to the workspace and names the main region after it", () => {
    useLayout.setState({ activeWorkspace: "api" });
    renderShell();
    const skip = screen.getByRole("link", { name: "Skip to workspace" });
    expect(skip.getAttribute("href")).toBe("#workspace");
    const main = screen.getByRole("main", { name: "API workspace" });
    expect(main.id).toBe("workspace");
    expect(screen.getByRole("status").textContent).toBe("API");
  });
});
