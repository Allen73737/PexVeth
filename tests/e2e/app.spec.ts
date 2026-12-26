import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";

const PASSWORD = "a-strong-password-9";
const ENGINE = "http://127.0.0.1:7411";

/** Every test also fails if the page reports an error on the way. */
const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(e.message));
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && problems.push(m.text()));
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** A new user, through the first-run steps, to an open chat. */
async function firstRun(page: Page): Promise<string> {
  const email = `e2e-${randomUUID()}@example.com`;
  await page.goto("/");
  const welcome = page.getByRole("dialog", { name: "Welcome to PexVeth" });
  await welcome.getByLabel("Email").fill(email);
  await welcome.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await welcome.getByRole("button", { name: "Create account" }).click();
  await welcome.getByRole("button", { name: "Start your first chat" }).click();
  await expect(welcome).toBeHidden();
  return email;
}

const go = (page: Page, workspace: string) => page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: workspace, exact: true }).click();

test("a new user gets from nothing to a saved answer", async ({ page }) => {
  await firstRun(page);
  const box = page.getByRole("textbox", { name: /message/i });
  await box.fill("hello there");
  await box.press("Enter");
  await expect(page.getByText("You said: hello there")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Welcome to PexVeth" })).toBeHidden();
  await page.getByRole("button", { name: /hello there/ }).first().click();
  await expect(page.getByText("You said: hello there")).toBeVisible();
});

test("every workspace and settings page opens", async ({ page }) => {
  await firstRun(page);
  for (const name of ["Studio", "API", "Projects", "Agents", "Workflows", "Knowledge", "Extensions", "Integrations", "Settings"]) {
    await go(page, name);
    await expect(page.getByRole("main", { name: `${name} workspace` })).toBeVisible();
    await expect(page.getByText("This workspace hit an error")).toBeHidden();
  }
  const sections = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button");
  for (const section of await sections.all()) {
    await section.click();
    await expect(section).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".settings__title").first()).toBeVisible();
    await expect(page.getByText("This workspace hit an error")).toBeHidden();
  }
});

test("a forgotten password can be replaced with a recovery code", async ({ page }) => {
  const email = await firstRun(page);
  await go(page, "Settings");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByLabel("Your password, to make codes").fill(PASSWORD);
  await page.getByRole("button", { name: "Make recovery codes" }).click();
  const code = (await page.getByRole("list", { name: "Your recovery codes" }).getByRole("listitem").first().textContent())!;
  // As on another PC: nothing remembered but the email and the code.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await go(page, "Chat");
  await page.getByRole("button", { name: "Sign in" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  await dialog.getByRole("button", { name: /forgot/i }).click();
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Recovery code").fill(code);
  await dialog.getByLabel("New password").fill("another-password-77");
  await dialog.getByRole("button", { name: "Set password and sign in" }).click();
  await expect(dialog).toBeHidden();
  const res = await page.request.post(`${ENGINE}/v1/auth/login`, { data: { email, password: PASSWORD, device: { name: "e2e", platform: "web" } } });
  expect(res.status()).toBe(401);
});

test("a meeting is written down, summed up and found again", async ({ page }) => {
  await firstRun(page);
  await go(page, "Knowledge");
  await page.getByRole("button", { name: "Meeting notes" }).click();
  await page.getByRole("checkbox", { name: /what this PC plays/ }).uncheck();
  await page.getByLabel("Meeting name").fill("Launch");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByText("Microphone only")).toBeVisible();
  // It goes on while using the rest of the app. The browser's pretend microphone beeps.
  await go(page, "Projects");
  await page.waitForTimeout(3_000);
  await page.getByRole("button", { name: "Recording a meeting" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText(/I heard \d+\.\d seconds\./).first()).toBeVisible();
  await page.getByRole("button", { name: "Write notes" }).click();
  await expect(page.getByRole("region", { name: "Notes" })).toContainText("You said: [0:0");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await page.getByLabel("Search everything").fill("heard");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("list", { name: "Results" }).getByRole("button", { name: "Launch" }).click();
  await expect(page.getByRole("article", { name: "Launch" })).toBeVisible();
});
