import { expect, test } from "@playwright/test";
import { SMOKE, preset, setupMockServer, toast } from "./support/mock";

// Plans, Lad nå and Forvarm from Hjem (design/redesign/HANDOFF.md).
// Mock mode only -- nothing here can reach a real charger.

setupMockServer();

test("UC1/UC3: create, edit and cancel a plan in the plan sheet", SMOKE, async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  await expect(page.getByText("Tilkoblet – ingen plan")).toBeVisible();

  await page.getByRole("link", { name: "Planlegg lading" }).click();
  const sheet = page.getByRole("dialog", { name: "Planlegg lading" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "90\u202F%" }).click();
  await expect(sheet.getByText(/^\+\d+,\d kWh$/)).toBeVisible();
  await sheet.getByRole("button", { name: "Lagre plan" }).click();

  await expect(page.getByText("Plan lagret")).toBeVisible();
  await expect(page.getByText(/^Starter ca\. \d\d:\d\d · klar /)).toBeVisible();
  await expect(page.getByText(/^Planlagt/)).toBeVisible();
  // (Hjem's ring "mål N %" has its own test below.)

  // Edit: the sheet opens prefilled with the saved target
  await page.getByRole("link", { name: "Endre plan" }).click();
  const edit = page.getByRole("dialog", { name: "Endre plan" });
  await expect(edit.getByRole("button", { name: "90\u202F%" })).toHaveAttribute("aria-pressed", "true");
  await edit.getByRole("button", { name: "100\u202F%" }).click();
  await edit.getByRole("button", { name: "Lagre plan" }).click();
  await expect(page.getByText("Plan lagret")).toBeVisible();

  // Cancel from the sheet, which now holds the edited target
  await page.getByRole("link", { name: "Endre plan" }).click();
  const again = page.getByRole("dialog", { name: "Endre plan" });
  await expect(again.getByRole("button", { name: "100\u202F%" })).toHaveAttribute("aria-pressed", "true");
  await again.getByRole("button", { name: "Avbryt plan" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Avbryte planen?" });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText(/^100\s% klar \d\d:\d\d i morgen slettes/)).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Behold" })).toBeFocused();
  await confirm.getByRole("button", { name: "Avbryt plan" }).click();
  await expect(toast(page).getByText("Plan avbrutt", { exact: true })).toBeVisible();
  await expect(page.getByText("Tilkoblet – ingen plan")).toBeVisible();

  // Angre on the toast brings the plan back
  await page.getByRole("button", { name: "Angre" }).click();
  await expect(page.getByText("Planen er tilbake")).toBeVisible();
  await expect(page.getByText(/^Planlagt/)).toBeVisible();
});

// The plan sheet turns a target % into kWh with the learned kWh per %;
// Hjem's ring shows the plan's own target % (fixed with D97).
test("Hjem's ring shows the plan's target %", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/?sheet=plan");
  const sheet = page.getByRole("dialog", { name: "Planlegg lading" });
  await sheet.getByRole("button", { name: "90\u202F%" }).click();
  await sheet.getByRole("button", { name: "Lagre plan" }).click();
  await expect(page.getByText("Plan lagret")).toBeVisible();
  await expect(page.getByText("mål 90\u202F%")).toBeVisible({ timeout: 5_000 });
});

test("the plan sheet starts at 08:00 (D56) and blocks a target at or below the battery", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/?sheet=plan");
  const sheet = page.getByRole("dialog", { name: "Planlegg lading" });
  await expect(sheet.getByRole("button", { name: "08:00" })).toHaveAttribute("aria-pressed", "true");
  await sheet.locator("#battery-now").fill("95");
  await sheet.getByRole("button", { name: "90\u202F%" }).click();
  await expect(sheet.getByText("Målet må være høyere enn batteriet nå.")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Lagre plan" })).toBeDisabled();
});

test("UC2: planning without a car says it starts when the car is connected", async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await page.goto("/?sheet=plan");
  await expect(page.getByRole("dialog").getByText(/Starter når bilen kobles til/)).toBeVisible();
});

test("/schedule/quick redirects to the plan sheet", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/schedule/quick");
  await expect(page).toHaveURL(/\/\?sheet=plan$/);
  await expect(page.getByRole("dialog", { name: "Planlegg lading" })).toBeVisible();
});

test("UC8: Forvarm starts power and opens the Forvarm sheet", SMOKE, async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  await page.getByRole("button", { name: "Forvarm bilen" }).click();
  const sheet = page.getByRole("dialog", { name: "Forvarm bilen" });
  await expect(sheet.getByText("Strøm til bilen er på")).toBeVisible();
  await expect(sheet.getByText(/^Startet \d\d:\d\d/)).toBeVisible();
  await expect(sheet.getByRole("link", { name: /Åpne myOpel/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Stopp strøm" }).click();
  await page.getByRole("alertdialog", { name: "Stoppe forvarmingen?" }).getByRole("button", { name: "Stopp forvarming" }).click();
  await expect(page.getByText("Lading stoppet")).toBeVisible();
});

test("UC5: Lad nå push action asks before starting", SMOKE, async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/?action=charge-now");
  const sheet = page.getByRole("dialog", { name: "Lade nå?" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByText("Lading startet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
});

test("Lad nå with a plan asks, then cancels the plan and charges", async ({ page }) => {
  await preset(page, "Planlagt");
  await page.goto("/");
  await page.getByRole("button", { name: "Lad nå" }).click();
  const confirm = page.getByRole("dialog", { name: "Lade nå i stedet for planen?" });
  await expect(confirm.getByText(/^Planen \(klar .+\) blir avbrutt/)).toBeVisible();
  await confirm.getByRole("button", { name: "Avbryt plan og lad" }).click();
  await expect(page.getByText("Lading startet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await page.goto("/history?tab=activity");
  await expect(page.getByText("Plan avbrutt").first()).toBeVisible();
});

test("declining the question keeps the plan and doesn't start anything", async ({ page }) => {
  await preset(page, "Planlagt");
  await page.goto("/");
  await page.getByRole("button", { name: "Forvarm bilen" }).click();
  await page
    .getByRole("dialog", { name: "Forvarme i stedet for planen?" })
    .getByRole("button", { name: "Behold" })
    .click();
  await expect(page.getByText(/^Planlagt/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Forvarm and Lad nå sheets warn that an open plan will be cancelled", async ({ page }) => {
  await preset(page, "Planlagt");
  await page.goto("/?action=charge-now");
  await expect(page.getByRole("dialog").getByText(/Dette avbryter planen/)).toBeVisible();
  await page.goto("/?sheet=preheat");
  const sheet = page.getByRole("dialog", { name: "Forvarm bilen" });
  await expect(sheet.getByText(/Dette avbryter planen/)).toBeVisible();
  await sheet.getByRole("button", { name: "Forvarm bilen" }).click();
  await expect(sheet.getByText(/^Startet \d\d:\d\d/)).toBeVisible();
  await expect(sheet.getByText(/Dette avbryter planen/)).toHaveCount(0);
});

test("Bruk reuses last plan's target % and time, from the battery now", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  await expect(page.getByText(/^Til 80\s% \(\+\d+,\d kWh\) · klar \d\d:\d\d i morgen$/)).toBeVisible();
  await page.getByRole("button", { name: "Bruk" }).click();
  await expect(page.getByText("Plan lagret")).toBeVisible();
  await expect(page.getByText("mål 80\u202F%")).toBeVisible();
});

test("a plan that's charging can't be edited, only stopped (D55)", async ({ page }) => {
  await preset(page, "Lader etter plan");
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Endre ›" })).toHaveCount(0);
  await page.goto("/?sheet=plan");
  const sheet = page.getByRole("dialog", { name: "Planen lader nå" });
  await expect(sheet.getByText(/kan ikke endres/)).toBeVisible();
  await sheet.getByRole("button", { name: "Avbryt plan" }).click();
  await page.getByRole("alertdialog", { name: "Avbryte planen?" }).getByRole("button", { name: "Avbryt plan" }).click();
  await expect(toast(page).getByText("Plan avbrutt", { exact: true })).toBeVisible();
});
