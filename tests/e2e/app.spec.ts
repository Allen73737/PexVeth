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

test("previews run what a model wrote, cut off from the app and the internet", async ({ page, problems }) => {
  await firstRun(page);
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  const say = async (lang: string, code: string) => {
    await page.getByRole("button", { name: "New chat" }).first().click();
    await box.fill(`here\n\`\`\`${lang}\n${code}\n\`\`\``);
    await box.press("Enter");
    await page.getByRole("button", { name: "Open in Canvas" }).last().click();
  };

  await say("tsx", `import { useState } from "react";\nexport default function Counter() {\n  const [n, setN] = useState<number>(0);\n  return <button onClick={() => setN(n + 1)}>Pressed {n}</button>;\n}`);
  const component = page.frameLocator('iframe[title="Component preview"]');
  await component.getByRole("button", { name: "Pressed 0" }).click();
  await expect(component.getByRole("button", { name: "Pressed 1" })).toBeVisible();
  // The stand-in model repeats what it was sent.
  await page.getByLabel("What to change").fill("make it blue");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await expect(page.getByText("sent it back unchanged")).toBeVisible();
  await page.getByRole("button", { name: "Close Canvas" }).click();

  await say("mermaid", "graph TD\n  A[Order] --> B[Paid]");
  await expect(page.frameLocator('iframe[title="Diagram preview"]').locator("svg").getByText("Order")).toBeVisible();
  await page.getByRole("button", { name: "Close Canvas" }).click();

  expect(problems).toEqual([]);
  await say(
    "html",
    `<p id="o">waiting</p><script>
let seen = []; try { localStorage.x = 1; seen.push("storage"); } catch {} try { parent.document.title; seen.push("app"); } catch {}
fetch("${ENGINE}/health", { mode: "no-cors" }).then(() => seen.push("engine")).catch(() => {}).then(() => { document.getElementById("o").textContent = "reached: " + (seen.join() || "nothing"); undefinedThing(); });
</script>`,
  );
  await expect(page.frameLocator('iframe[title="HTML preview"]').getByText("reached: nothing")).toBeVisible();
  await expect(page.getByText("undefinedThing is not defined")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow for this preview" })).toBeVisible();
  // The refusals and the mistake above are the point of this page.
  problems.length = 0;
});

test("a new chat stays open when an older list of chats arrives after it", async ({ page }) => {
  await firstRun(page);
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  // The list is asked for again once the first answer is there. Hold that one back until there is a second chat.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let asked = () => {};
  const waiting = new Promise<void>((r) => (asked = r));
  await page.route(
    (url) => url.pathname === "/v1/conversations",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      asked();
      await held;
      await route.fulfill({ response }).catch(() => {}); // The page may have given up on it.
    },
  );
  await box.fill("first");
  await box.press("Enter");
  await waiting;
  await page.getByRole("button", { name: "New chat" }).first().click();
  const created = page.getByRole("heading", { name: "New chat" });
  await expect(created).toBeVisible();
  await box.fill("second");
  await box.press("Enter");
  await expect(page.getByText("You said: second")).toBeVisible();
  release();
  await page.waitForTimeout(700);
  await expect(page.getByText("You said: second")).toBeVisible();
});

test("the message box and the whole menu fit in the smallest window", async ({ page }) => {
  await firstRun(page);
  await page.setViewportSize({ width: 960, height: 600 });
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(box).toBeInViewport({ ratio: 1 });
  expect((await box.boundingBox())!.width).toBeGreaterThan(400);
  await expect(page.getByRole("button", { name: "Send message" })).toBeInViewport({ ratio: 1 });
  const settings = (await page.getByRole("button", { name: "Settings", exact: true }).first().boundingBox())!;
  // The status bar has the last 30 pixels.
  expect(settings.y + settings.height).toBeLessThanOrEqual(571);
});
