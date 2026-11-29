import { expect, test, type Page } from "@playwright/test";

// Shared steps for the mock-mode UI tests. Each worker has its own mock
// server (playwright.config.ts), so these only ever touch this worker's data.

export async function login(page: Page) {
  await page.goto("/login");
  if (page.url().endsWith("/login")) {
    await page.getByRole("button", { name: "Roger" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  }
}

// The panel shows the newest 40 log lines, so counting lines breaks once
// older ones scroll out. Each line carries an ever-increasing data-log-seq:
// wait for a line newer than the newest one before the action.
export async function newestLogSeq(page: Page): Promise<number> {
  const first = page.locator("[data-log-seq]").first();
  return (await first.count()) ? Number(await first.getAttribute("data-log-seq")) : 0;
}

export async function untilNewLogLine(page: Page, text: string, act: () => Promise<void>) {
  const before = await newestLogSeq(page);
  await act();
  await expect
    .poll(async () => {
      for (const li of await page.locator("[data-log-seq]").all()) {
        if (Number(await li.getAttribute("data-log-seq")) <= before) break;
        if ((await li.textContent())?.includes(text)) return true;
      }
      return false;
    })
    .toBe(true);
}

export async function preset(page: Page, label: string) {
  await page.goto("/dev/mock");
  await untilNewLogLine(page, `Scenario: ${label}`, () =>
    page.getByRole("button", { name: label, exact: true }).click(),
  );
  // A scenario keeps the panel's charger choices (command delay, warning);
  // tests start from none and set them after the scenario when they need them.
  for (const [setting, log] of [
    ["Kommando-forsinkelse", "Kommandoer vises i laderens status etter 0 s"],
    ["Laderen melder", "Laderen melder ingen advarsler"],
  ] as const) {
    const select = page.getByLabel(setting);
    if ((await select.inputValue()) !== "0") await untilNewLogLine(page, log, async () => {
      await select.selectOption("0");
    });
  }
}

export async function mockButton(page: Page, name: string) {
  if (!page.url().endsWith("/dev/mock")) await page.goto("/dev/mock");
  await page.getByRole("button", { name, exact: true }).click();
}

export async function tick(page: Page) {
  if (!page.url().endsWith("/dev/mock")) await page.goto("/dev/mock");
  await untilNewLogLine(page, "Cron-tick: 200", () => mockButton(page, "Kjør cron-tick"));
}

/** "Nullstill alt": the seed data, a new charger and an empty panel log. */
export async function resetAll(page: Page) {
  await page.goto("/dev/mock");
  await page.getByRole("button", { name: "Nullstill alt til startdata", exact: true }).click();
  await expect(page.getByText("Alt nullstilt til startdata")).toBeVisible();
}

/**
 * The hooks every spec file uses: this worker's server back to the seed
 * before the file's first test (another file may have run on it before),
 * logged in as Roger, and no native browser dialogs.
 */
export function setupMockServer() {
  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page);
    await resetAll(page);
    await page.close();
  });

  test.beforeEach(async ({ page }) => {
    // The app has its own confirm dialog; a native browser dialog is a regression.
    page.on("dialog", (dialog) => {
      throw new Error(`Unexpected browser dialog: ${dialog.message()}`);
    });
    await login(page);
  });
}

export const SMOKE = { tag: "@smoke" } as const;

/** The toasts (sonner): the same words can also be in Hjem's Siste hendelser. */
export const toast = (page: Page) => page.getByRole("region", { name: /^Notifications/ });
