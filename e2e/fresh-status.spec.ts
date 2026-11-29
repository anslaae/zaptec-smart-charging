import { expect, test } from "@playwright/test";
import { mockButton, preset, resetAll, tick, untilNewLogLine, setupMockServer } from "./support/mock";

// Forvarm while charging (D67/D68), fresh status and stale screens (D71), charger health (D73) and the mock panel.
// Mock mode only -- nothing here can reach a real charger.

setupMockServer();

test("D67: Forvarm while a plan charges offers a hold, with what it may add", async ({ page }) => {
  for (const label of ["Lader etter plan", "Smart lading – lader"]) {
    await preset(page, label);
    await page.goto("/");
    await page.getByRole("link", { name: "Forvarm bilen" }).click();
    const sheet = page.getByRole("dialog", { name: "Forvarm bilen" });
    await expect(sheet.getByText("Strøm er på – lading pågår")).toBeVisible();
    // Before confirming: until when, and the extra kWh / kr at today's price
    await expect(
      sheet.getByText(/^Strømmen holdes på til \d\d:\d\d\. Bilen kan lade (forbi \d+\s%|mer enn planen) i mellomtiden – ca\. \d+(,\d)? kWh \/ \d+ kr ekstra ved dagens pris\./),
    ).toBeVisible();
    await expect(sheet.getByText(/Dette avbryter planen/)).toHaveCount(0);
    await sheet.getByRole("button", { name: "Hold strømmen på" }).click();
    await expect(sheet.getByText(/^Strøm holdes på til \d\d:\d\d$/)).toBeVisible();
    // Hjem: the plan is kept, with the hold line
    await page.goto("/");
    await expect(page.getByText(/^Forvarming – strøm holdes på til \d\d:\d\d$/)).toBeVisible();
    if (label === "Lader etter plan") await expect(page.getByRole("button", { name: "Avbryt plan" })).toBeVisible();
    // A tick keeps it charging under the hold
    await tick(page);
    await page.goto("/");
    await expect(page.getByText(/^Forvarming – strøm holdes på til/)).toBeVisible();
  }
});

test("D67: Forvarm during Lad nå: power is already on, nothing to confirm", async ({ page }) => {
  await preset(page, "Lad nå");
  await page.goto("/");
  await page.getByRole("link", { name: "Forvarm bilen" }).click();
  const sheet = page.getByRole("dialog", { name: "Forvarm bilen" });
  await expect(sheet.getByText("Strøm er på – lading pågår")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Forvarm bilen|Hold strømmen på/ })).toHaveCount(0);
  await expect(sheet.getByRole("link", { name: /Åpne myOpel/ })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await expect(page.getByText(/^Forvarming – strøm holdes på/)).toHaveCount(0);
});

test("D68: the car stops drawing during Forvarm: amber line, one push, cleared when it draws again", async ({ page }) => {
  await resetAll(page);
  await preset(page, "Forvarmer");
  await page.goto("/");
  await expect(page.getByText(/sluttet å trekke strøm/)).toHaveCount(0);

  await mockButton(page, "Bilen slutter å trekke strøm");
  await tick(page);
  const pushLine = page.locator("[data-log-seq]").filter({ hasText: "Forvarming bruker batteriet — Bilen sluttet å trekke strøm fra laderen kl." });
  await expect(pushLine).toHaveCount(1);
  await page.goto("/");
  await expect(page.getByTestId("incident-card")).toContainText("Bilen har sluttet å trekke strøm");
  await expect(page.getByTestId("incident-card")).toContainText("Forvarmingen går nå på batteriet.");
  await page.goto("/?sheet=preheat");
  await expect(
    page.getByRole("dialog", { name: "Forvarm bilen" }).getByText("Bilen har sluttet å trekke strøm – forvarmingen går nå på batteriet."),
  ).toBeVisible();

  // Another tick: still on battery, but no second push
  await tick(page);
  await expect(pushLine).toHaveCount(1);

  await mockButton(page, "Bilen trekker strøm igjen");
  await tick(page);
  await page.goto("/");
  await expect(page.getByText(/sluttet å trekke strøm/)).toHaveCount(0);
});

test("D71: Lad nå on a second phone that still shows 'not charging' says who already started it", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  const phone2 = await page.context().newPage();
  await phone2.goto("/");
  await expect(phone2.getByRole("button", { name: "Lad nå" })).toBeEnabled();

  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();

  // phone2 hasn't refreshed: it still offers Lad nå.
  await phone2.getByRole("button", { name: "Lad nå" }).click();
  await expect(phone2.getByText(/^Lader allerede \(startet av Roger \d\d:\d\d\)$/)).toBeVisible();
  // …and gets the fresh screen with the answer.
  await expect(phone2.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await phone2.close();
});

test("D71: Stopp from an out-of-date screen doesn't stop a session someone else started since", async ({ page }) => {
  await preset(page, "Lad nå");
  await page.goto("/");
  const phone2 = await page.context().newPage();
  await phone2.goto("/");
  await expect(phone2.getByRole("button", { name: "Stopp lading" })).toBeEnabled();

  // Someone stops and starts again on the first phone.
  await page.getByRole("button", { name: "Stopp lading" }).click();
  await page.getByRole("alertdialog", { name: "Stoppe ladingen?" }).getByRole("button", { name: "Stopp lading" }).click();
  await expect(page.getByText("Lading stoppet")).toBeVisible();
  await page.goto("/");
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();

  // phone2 still shows the first session: its Stopp is refused.
  await phone2.getByRole("button", { name: "Stopp lading" }).click();
  await phone2.getByRole("alertdialog", { name: "Stoppe ladingen?" }).getByRole("button", { name: "Stopp lading" }).click();
  await expect(phone2.getByText("Statusen har endret seg – sjekk igjen")).toBeVisible();
  await phone2.close();

  // The new session still runs: the last charger command is the start.
  await page.goto("/dev/mock");
  await expect(page.locator("[data-log-seq]").filter({ hasText: "StopChargingFinal" }).first()).toBeVisible();
  const lastCommand = page.locator("[data-log-seq]").filter({ hasText: /ResumeCharging|StopChargingFinal/ }).first();
  await expect(lastCommand).toContainText("ResumeCharging");
});

test("D71: Stopp when it has already been stopped says so and sends nothing", async ({ page }) => {
  await preset(page, "Lad nå");
  await page.goto("/");
  const phone2 = await page.context().newPage();
  await phone2.goto("/");
  await expect(phone2.getByRole("button", { name: "Stopp lading" })).toBeEnabled();

  await page.getByRole("button", { name: "Stopp lading" }).click();
  await page.getByRole("alertdialog", { name: "Stoppe ladingen?" }).getByRole("button", { name: "Stopp lading" }).click();
  await expect(page.getByText("Lading stoppet")).toBeVisible();

  await phone2.getByRole("button", { name: "Stopp lading" }).click();
  await phone2.getByRole("alertdialog", { name: "Stoppe ladingen?" }).getByRole("button", { name: "Stopp lading" }).click();
  await expect(phone2.getByText("Allerede stoppet", { exact: true })).toBeVisible();
  await expect(phone2.getByRole("button", { name: "Lad nå" })).toBeVisible();
  await phone2.close();
});

test("D71: after Lad nå Hjem waits for the charger, with buttons locked, until Zaptec shows it", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.getByLabel("Kommando-forsinkelse").selectOption("8");
  await expect(page.getByText("Kommandoer vises i laderens status etter 8 s")).toBeVisible();
  await page.goto("/");
  await page.getByRole("button", { name: "Lad nå" }).click();

  const waiting = page.getByTestId("freshness");
  await expect(waiting).toHaveText("Venter på at laderen starter…");
  // The action buttons are locked meanwhile.
  const actions = page.getByRole("button", { name: /^(Lad nå|Forvarm bilen|Stopp lading)$/ });
  expect(await actions.count()).toBeGreaterThan(0);
  for (const button of await actions.all()) await expect(button).toBeDisabled();
  // Polling picks the change up without a manual refresh (lag 8 s, polled every 5 s).
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeEnabled({ timeout: 20_000 });
  await expect(waiting).toHaveCount(0);
});

test("D71: a screen shown again after 10 s says it's updating and locks buttons until fresh", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Lad nå" })).toBeEnabled();
  // Watch for the lock: the line and disabled buttons, however briefly they show.
  await page.evaluate(() => {
    const w = window as unknown as { __sawLock?: boolean };
    new MutationObserver(() => {
      const line = document.querySelector("[data-testid=freshness]");
      const button = [...document.querySelectorAll("main button")].find((b) => b.textContent === "Lad nå") as
        | HTMLButtonElement
        | undefined;
      if (line?.textContent === "Oppdaterer…" && button?.disabled) w.__sawLock = true;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  // The app goes to the background (no refreshes meanwhile) and comes back after 11 s.
  const setVisibility = (state: "hidden" | "visible") =>
    page.evaluate((s) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  await setVisibility("hidden");
  await page.waitForTimeout(11_000);
  await setVisibility("visible");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __sawLock?: boolean }).__sawLock ?? false)).toBe(true);
  await expect(page.getByTestId("freshness")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lad nå" })).toBeEnabled();
});

test("D73/D75: a charger warning stays in Innstillinger, and is a fault card on Hjem while charging is wanted", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  // §6g: the health line lives on Innstillinger → Lader
  await page.goto("/settings/charger");
  await expect(page.getByText("Tilkoblet · ingen feil · signal -71 dBm")).toBeVisible();

  await page.goto("/dev/mock");
  await page.getByLabel("Laderen melder").selectOption("2");
  await expect(page.getByText("Laderen melder advarsel 2")).toBeVisible();
  await page.goto("/settings/charger");
  await expect(page.getByText(/^Feil: høy temperatur.*WARNING_TEMPERATURE/)).toBeVisible();
  await page.goto("/");
  await expect(page.getByTestId("incident-card")).toHaveCount(0);

  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await mockButton(page, "Bilen slutter å trekke strøm");
  await tick(page);
  await page.goto("/");
  const card = page.getByTestId("incident-card");
  await expect(card).toHaveAttribute("data-tone", "fault");
  await expect(card).toContainText("Laderen melder en feil");
  await expect(card).toContainText("Høy temperatur. Ladingen er stoppet.");
  await expect(card.getByRole("button", { name: "Prøv igjen" })).toBeVisible();
});

test("Mock panel in one tab changes Hjem in another, without a reload", async ({ page }) => {
  // Hjem in this tab, the panel in a second tab of the same browser -- both
  // stay visible, like two windows side by side.
  await preset(page, "Tilkoblet – ingen plan");
  const panel = await page.context().newPage();
  await panel.goto("/dev/mock");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Lad nå" })).toBeEnabled();

  // Unplugging in the panel shows on Hjem at once (well inside the minute refresh).
  await panel.getByRole("button", { name: "Koble fra bil", exact: true }).click();
  await expect(page.getByText("Ikke tilkoblet", { exact: true })).toBeVisible({ timeout: 10_000 });
  await panel.getByLabel("Laderen melder").selectOption("2");
  await expect(panel.getByText("Laderen melder advarsel 2")).toBeVisible();

  // "Kommando-forsinkelse" survives picking a scenario afterwards.
  await panel.getByLabel("Kommando-forsinkelse").selectOption("20");
  await expect(panel.getByText("Kommandoer vises i laderens status etter 20 s")).toBeVisible();
  await untilNewLogLine(panel, "Scenario: Tilkoblet – ingen plan", () =>
    panel.getByRole("button", { name: "Tilkoblet – ingen plan", exact: true }).click(),
  );
  await expect(panel.getByLabel("Kommando-forsinkelse")).toHaveValue("20");
  await expect(panel.getByLabel("Laderen melder")).toHaveValue("2");

  // Lad nå on Hjem then waits for the charger.
  await expect(page.getByRole("button", { name: "Lad nå" })).toBeEnabled();
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByTestId("freshness")).toHaveText("Venter på at laderen starter…");
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeDisabled();

  // Back to normal.
  await panel.getByLabel("Laderen melder").selectOption("0");
  await expect(panel.getByText("Laderen melder ingen advarsler")).toBeVisible();
  await panel.getByLabel("Kommando-forsinkelse").selectOption("0");
  await expect(panel.getByText("Kommandoer vises i laderens status etter 0 s")).toBeVisible();
  await panel.close();
});
