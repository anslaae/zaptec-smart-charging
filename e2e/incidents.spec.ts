import { expect, test, type Page } from "@playwright/test";
import { mockButton, preset, resetAll, tick, setupMockServer } from "./support/mock";

// D75: unexpected stops are always visible; D72: Zaptec's exact final energy.
// Mock mode only -- nothing here can reach a real charger.

setupMockServer();

async function shiftIncidents(page: Page) {
  // The incident waits (2 min, 5 min, 10 min, 30 min) without waiting: timestamps move back 10 min, then a tick.
  await mockButton(page, "Spol varsler 10 min fram");
  await expect(page.getByText("Varsler: tiden spolt 10 min fram").first()).toBeVisible();
  await tick(page);
}

async function chargeNowWithEnergy(page: Page) {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await mockButton(page, "+1 kWh");
  await tick(page); // binds the row and reads its energy
}

const pushLines = (page: Page, title: string) => page.locator("[data-log-seq]").filter({ hasText: `[push] ${title}` });

test("D75: the car stops during Lad nå: amber card, Avslutt ladingen, one push, one activity line", async ({ page }) => {
  await resetAll(page);
  await chargeNowWithEnergy(page);
  await mockButton(page, "Bilen slutter å trekke strøm");
  await shiftIncidents(page);
  await expect(pushLines(page, "Bilen sluttet å lade — Stoppet ved")).toHaveCount(1);

  await page.goto("/");
  await expect(page.getByText("Bilen sluttet å lade", { exact: true })).toBeVisible();
  const card = page.getByTestId("incident-card");
  await expect(card).toHaveAttribute("data-tone", "declined");
  await expect(card).toContainText("Trolig bilens ladegrense eller timer");
  await expect(card.getByRole("link", { name: "Åpne myOpel ↗" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Avslutt ladingen" })).toBeVisible();
  await expect(page.getByText(/^Bilen sluttet å lade – \d+\s%$/)).toBeVisible();

  // Another tick: no second push. Drawing again clears it.
  await tick(page);
  await expect(pushLines(page, "Bilen sluttet å lade")).toHaveCount(1);
  await mockButton(page, "Bilen trekker strøm igjen");
  await tick(page);
  await page.goto("/");
  await expect(page.getByTestId("incident-card")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
});

test("D75: a plan whose car stops before the target keeps its plan row and Avbryt plan", async ({ page }) => {
  await resetAll(page);
  await preset(page, "Lader etter plan");
  await tick(page);
  await mockButton(page, "Bilen slutter å trekke strøm");
  // The plan sends its starts (D64: three tries); the car ignores them. No fault push for that.
  for (let i = 0; i < 4; i++) await tick(page);
  await shiftIncidents(page);
  await expect(pushLines(page, "Bilen sluttet å lade — Stoppet ved")).toHaveCount(1);
  await expect(pushLines(page, "Ladingen stoppet")).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByText("Bilen sluttet å lade", { exact: true })).toBeVisible();
  await expect(page.getByTestId("incident-card")).toContainText("Planen blir ikke ferdig hvis bilen ikke tar strøm");
  await expect(page.getByRole("button", { name: "Avbryt plan" })).toBeVisible();
});

test("D75: the charger offline during Lad nå: fault card after 10 min, one Prøv igjen, then 'Laderen er tilbake'", async ({ page }) => {
  await resetAll(page);
  await chargeNowWithEnergy(page);
  await page.getByText("Laderen er online").click();
  await expect(page.getByRole("checkbox", { name: "Laderen er online" })).not.toBeChecked();
  await tick(page);
  await shiftIncidents(page);
  await expect(pushLines(page, "Laderen svarer ikke")).toHaveCount(1);

  await page.goto("/");
  const card = page.getByTestId("incident-card");
  await expect(card).toHaveAttribute("data-tone", "fault");
  await expect(card).toContainText("Ingen kontakt med laderen");
  await expect(card).toContainText("Kabelen: sitter den godt i bilen og laderen?");
  await card.getByRole("button", { name: "Prøv igjen" }).click();
  await expect(page.getByText("Laderen svarer fortsatt ikke")).toBeVisible();
  await expect(card.getByRole("button", { name: "Prøv igjen" })).toHaveCount(0);

  await page.goto("/dev/mock");
  await page.getByText("Laderen er online").click();
  await expect(page.getByRole("checkbox", { name: "Laderen er online" })).toBeChecked();
  await tick(page);
  await page.goto("/");
  await expect(page.getByTestId("incident-card")).toHaveCount(0);
  await expect(page.getByText("Laderen er tilbake")).toBeVisible();
  await expect(page.getByText("Prøvde igjen (Roger)")).toBeVisible();
});

test("D75: unplugging before a plan's target leaves a line in Aktivitet, no warning", async ({ page }) => {
  await resetAll(page);
  await preset(page, "Lader etter plan");
  await tick(page);
  await mockButton(page, "Koble fra bil");
  await tick(page);
  await expect(page.locator("[data-log-seq]").filter({ hasText: "[push] Bilen" })).toHaveCount(0);
  await page.goto("/history?tab=activity");
  await expect(page.getByText(/^Koblet fra ved \d+\s% – planen ble ikke ferdig$/)).toBeVisible();
});

test("D72: unplugging records Zaptec's exact final energy for the session", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await tick(page); // binds and reads 0 kWh
  // Energy the tick never saw: delivered right before the unplug.
  await mockButton(page, "+1 kWh");
  await mockButton(page, "+1 kWh");
  await mockButton(page, "Koble fra bil");
  await tick(page); // closes the row with the last reading (0), then CompletedSession raises it
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "Historikk" })).toBeVisible();
  await expect(
    page.locator("li").filter({ hasText: /I dag ·/ }).filter({ hasText: "Lad nå" }).filter({ hasText: /2,\d kWh/ }).first(),
  ).toBeVisible();
});
