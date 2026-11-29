import { expect, test } from "@playwright/test";
import { SMOKE, mockButton, preset, resetAll, setupMockServer, tick, toast } from "./support/mock";

// What happens on plug-in (Lad med en gang, Smart), lending, plans finishing, and Hjem without the car.
// Mock mode only -- nothing here can reach a real charger.

setupMockServer();

test("plug-in without a plan sends the Planlegg / Lad nå push", async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await tick(page);
  await mockButton(page, "Koble til bil");
  await tick(page);
  await expect(page.getByText(/Bilen er koblet til — Batteri \d+\s%/)).toBeVisible();
  await expect(page.getByText(/StopChargingFinal/).first()).toBeVisible();
});

test("UC14: 'Lad med en gang' lets an unplanned session run", async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await page.goto("/settings");
  await page.getByRole("button", { name: /Når bilen kobles til/ }).click();
  const sheet = page.getByRole("dialog", { name: "Når bilen kobles til" });
  await sheet.getByRole("radio", { name: /Lad med en gang/ }).check();
  // Both automatic choices pick a target % (owner decision D51)
  await expect(sheet.getByText("Lader til 80\u202F% med en gang («Automatisk»)")).toBeVisible();
  await sheet.getByRole("button", { name: "70\u202F%" }).click();
  await sheet.getByRole("button", { name: "Lagre" }).click();
  // No "Hvor lenge?" dialog any more
  await expect(page.getByText("Lagret", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Lad med en gang · 70\u202F% ›")).toBeVisible();
  await expect(page.getByText(/kan da lade/)).toBeVisible();

  // Battery 62 %, target 70 % of 46 kWh → stops after ~3,7 kWh
  await tick(page);
  await mockButton(page, "Koble til bil");
  await tick(page);
  await page.goto("/");
  await expect(page.getByText(/^Lader automatisk/)).toBeVisible();
  for (let i = 0; i < 4; i++) await mockButton(page, "+1 kWh");
  await tick(page);
  await expect(page.getByText(/StopChargingFinal/).first()).toBeVisible();
  await page.goto("/history?tab=activity");
  await expect(page.getByText("Automatisk lading nådde målet").first()).toBeVisible();

  // Back to "Vent på plan" doesn't ask
  await page.goto("/settings");
  await page.getByRole("button", { name: /Når bilen kobles til/ }).click();
  await page.getByRole("dialog", { name: "Når bilen kobles til" }).getByRole("radio", { name: /Vent på plan/ }).check();
  await page.getByRole("dialog", { name: "Når bilen kobles til" }).getByRole("button", { name: "Lagre" }).click();
  await expect(page.getByText("Lagret", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("UC16: Smart lading plans the night on plug-in and shows it on Hjem", SMOKE, async ({ page }) => {
  await preset(page, "Smart lading – venter");
  // The real tick planned it and sent smart_planned
  await expect(page.getByText(/Planlagt i natt — Lader til 80\s% \d\d:\d\d–\d\d:\d\d · ca\. \d+ kr\./)).toBeVisible();
  await page.goto("/");
  // HANDOFF §6g: waiting reads "Smart er på"
  await expect(page.getByText("Smart er på", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Lader (i natt )?\d\d:\d\d–\d\d:\d\d$/)).toBeVisible();
  await expect(page.getByText(/^Klar til \d\d:\d\d .+ · \+[\d,]+ kWh$/)).toBeVisible();
  await expect(page.getByText("Kveldstopp", { exact: true })).toBeVisible();
  // D93: with Everket's flat nettleie every hour costs the same, so charging now
  // would cost the same as the plan and the "sparer" line is (rightly) hidden.
  await expect(page.getByText(/sparer ca\. \d+ kr og kveldstoppen/)).toHaveCount(0);
  await expect(page.getByText(/^ca\. \d+ kr$/)).toBeVisible();
  // "Egen plan" (Overstyr for i natt, §6g) opens the plan sheet for this row
  await page.getByRole("group", { name: "Overstyr for i natt" }).getByRole("link", { name: "Egen plan" }).click();
  await expect(page.getByRole("dialog", { name: "Endre plan" })).toBeVisible();
  await page.getByRole("dialog", { name: "Endre plan" }).getByRole("button", { name: "Lukk" }).click();
  // Lad nå takes over without asking
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByText("Lading startet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  await page.goto("/history?tab=activity");
  await expect(page.getByText("Smart slått av for denne ladingen").first()).toBeVisible();
  await expect(page.getByText("Lading planlagt (Smart)").first()).toBeVisible();
});

test("UC16: Avbryt for i natt stops Smart lading for this plug-in", async ({ page }) => {
  await preset(page, "Smart lading – lader");
  await page.goto("/");
  await expect(page.getByText("Smart", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Lader – ferdig ca\. \d\d:\d\d$/)).toBeVisible();
  await page.getByRole("button", { name: "Avbryt for i natt" }).click();
  await page.getByRole("alertdialog", { name: "Avbryte planen?" }).getByRole("button", { name: "Avbryt plan" }).click();
  await expect(toast(page).getByText("Plan avbrutt", { exact: true })).toBeVisible();
  // Not planned again for the same plug-in
  await tick(page);
  await page.goto("/");
  await expect(page.getByText("Tilkoblet – ingen plan")).toBeVisible();
});

test("UC16: Smart lading settings in the Når bilen kobles til sheet", async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await page.goto("/settings");
  await page.getByRole("button", { name: /Når bilen kobles til/ }).click();
  const sheet = page.getByRole("dialog", { name: "Når bilen kobles til" });
  await sheet.getByRole("radio", { name: /^Smart/ }).check();
  // D93: Everket's nettleie is flat, so one price for every hour (55,2 + 34,2 øre).
  await expect(sheet.getByText("Samme pris hele døgnet · 89 øre/kWh")).toBeVisible();
  await expect(sheet.getByText(/^Billigst:/)).toHaveCount(0);
  await sheet.getByRole("button", { name: "90\u202F%" }).click();
  await sheet.getByLabel("Klar til, hverdager").selectOption("07:00");
  await sheet.getByRole("button", { name: "Lagre" }).click();
  await expect(page.getByText("Smart · 90\u202F% innen 07:00 ›")).toBeVisible();
});

test("UC15: lending the charger shows the guest state until it ends", SMOKE, async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await page.goto("/settings");
  await page.getByRole("button", { name: "Lån ut", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Låne ut laderen?" });
  await dialog.getByRole("textbox").fill("Nabo i nr. 3");
  await dialog.getByRole("button", { name: "Lån ut" }).click();
  await expect(page.getByText("Laderen er lånt ut", { exact: true })).toBeVisible();
  await expect(page.getByText(/Lånt ut til Nabo i nr\. 3/)).toBeVisible();

  await page.goto("/");
  await expect(page.getByText("Lånt ut – venter på gjesten")).toBeVisible();
  await expect(page.getByText(/^Lånt ut til Nabo i nr\. 3 · /)).toBeVisible();
  await page.getByRole("button", { name: "Avslutt utlån" }).click();
  await expect(page.getByText("Utlånet er avsluttet")).toBeVisible();
  await expect(page.getByText("Ikke tilkoblet").first()).toBeVisible();
});

test("lending and plans are mutually exclusive", async ({ page }) => {
  await preset(page, "Planlagt");
  await page.goto("/settings");
  await page.getByRole("button", { name: "Lån ut", exact: true }).click();
  const lend = page.getByRole("dialog", { name: "Låne ut laderen?" });
  await expect(lend.getByText(/Planen \(klar .+\) blir avbrutt\./)).toBeVisible();
  await lend.getByRole("button", { name: "Lån ut" }).click();
  await expect(page.getByText(/Lånt ut nå/)).toBeVisible();

  // While lent out: no plan sheet, but Lad nå works as usual
  await page.goto("/?sheet=plan");
  const sheet = page.getByRole("dialog", { name: "Laderen er lånt ut" });
  await expect(sheet.getByText(/Avslutt utlånet for å planlegge/)).toBeVisible();
  await sheet.getByRole("button", { name: "Lukk" }).click();
  // The plugged-in car was taken as the guest's and started; Stopp / Lad nå work as usual
  await page.getByRole("button", { name: "Stopp lading" }).click();
  // Guest car: the dialog doesn't claim to know its battery %
  const stop = page.getByRole("alertdialog", { name: "Stoppe ladingen?" });
  await expect(stop.getByText(/^Bilen har fått [\d,]+ kWh\. Den lader ikke mer/)).toBeVisible();
  await stop.getByRole("button", { name: "Stopp lading" }).click();
  await expect(page.getByText("Lading stoppet")).toBeVisible();
  // Stopping didn't end the lending
  await expect(page.getByRole("button", { name: "Avslutt utlån" })).toBeVisible();
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByText("Lading startet")).toBeVisible();
  await page.getByRole("button", { name: "Avslutt utlån" }).click();
  await expect(page.getByText("Utlånet er avsluttet")).toBeVisible();
});

test("Fullfør plan in the mock panel ends in the ready state with the push", SMOKE, async ({ page }) => {
  await preset(page, "Lader etter plan");
  await mockButton(page, "Fullfør plan");
  // D86 (scheduler lane): a plan ended by the car's own reading says "Bilen meldte …".
  await expect(page.getByText(/Bilen er klar — (Ladet til ca\.|Bilen meldte) \d+\s%/)).toBeVisible();
  await page.goto("/");
  // HANDOFF §3 ready: status without the %, ring at the reached %, "Siste lading"
  // (also listed in Siste hendelser, so take the status line, which comes first)
  await expect(page.getByText("Bilen er klar", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/^Ferdig \d\d:\d\d · .+ (før|etter) fristen \d\d:\d\d$/)).toBeVisible();
  await expect(page.getByText("mål nådd")).toBeVisible();
  await expect(page.getByText("Siste lading")).toBeVisible();
  // Design 6c: the line starts with the car
  await expect(page.getByText("Opel Mokka-e · plan av Roger")).toBeVisible();
  await expect(page.getByRole("link", { name: "Detaljer ›" })).toHaveAttribute("href", /\/history#session-/);
  await expect(page.getByRole("button", { name: "Lad nå" })).toBeVisible();
});

test("unplugged Hjem: last reading in the ring, kWh left and Koblet fra", SMOKE, async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await page.goto("/");
  await expect(page.getByText("Ikke tilkoblet", { exact: true })).toBeVisible();
  await expect(page.getByText(/^ca\. \d+ kWh igjen$/)).toBeVisible();
  await expect(page.getByRole("img", { name: /^Batteri 62\s%, sist målt \d\d:\d\d$/ })).toBeVisible();
  await expect(page.getByText(/^målt \d\d:\d\d$/)).toBeVisible();
  // Design 6c: since the unplug (26 h ago in the preset), with a day word, never a bare HH:MM
  const card = page.getByRole("region", { name: "Koblet fra" });
  await expect(card.getByText(/^i (dag|går) \d\d:\d\d$/)).toBeVisible();
  await expect(card.getByText("−18\u202F%", { exact: true })).toBeVisible();
  await expect(card.getByText("ca. 41 km", { exact: true })).toBeVisible();
  await expect(card.getByText(/^i dag \d\d:\d\d · 62\s%$/)).toBeVisible();
});

test("D64: a charger that won't start gets three tries, then one push", async ({ page }) => {
  await resetAll(page);
  await preset(page, "Lader etter plan");
  // Re-plug with RFID required: ResumeCharging can't start the new session
  await mockButton(page, "Koble fra bil");
  await page.getByText("Laderen krever innlogging (RFID)").click();
  await expect(page.getByRole("checkbox", { name: "Laderen krever innlogging (RFID)" })).toBeChecked();
  await mockButton(page, "Koble til bil");
  const resumes = page.getByText(/\[command\] ResumeCharging/);
  const push = page.getByText(/\[push\] Ladingen stoppet/);
  const resumesBefore = await resumes.count();
  const pushesBefore = await push.count();
  for (let i = 0; i < 5; i++) await tick(page);
  await expect(resumes).toHaveCount(resumesBefore + 3);
  await expect(push).toHaveCount(pushesBefore + 1);
  // (Hjem shows its own "Jeg styrer ikke laderen" card while RFID is
  // required; the D64 line on the planned card is covered by the debug scenario.)
  // Re-plugging resets the count: it tries again
  await page.goto("/dev/mock");
  await mockButton(page, "Koble fra bil");
  await mockButton(page, "Koble til bil");
  await tick(page);
  await expect(resumes).toHaveCount(resumesBefore + 4);
  await page.getByText("Laderen krever innlogging (RFID)").click();
  await expect(page.getByRole("checkbox", { name: "Laderen krever innlogging (RFID)" })).not.toBeChecked();
});

test("unplugged Hjem keeps the % when the Smartcar API fails (latest webhook reading)", async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await page.getByText("Smartcar svarer ikke").click();
  await expect(page.getByRole("checkbox", { name: "Smartcar svarer ikke" })).toBeChecked();
  await page.goto("/");
  await expect(page.getByText("Ikke tilkoblet", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Batteri 62\s%, sist målt \d\d:\d\d$/ })).toBeVisible();
  // Tab away and back: still there
  await page.getByRole("link", { name: "Historikk" }).click();
  await expect(page.getByRole("heading", { name: "Historikk" })).toBeVisible();
  // Keyboard: the Next dev badge covers the Hjem tab at phone width in dev mode.
  await page.getByRole("link", { name: "Hjem" }).press("Enter");
  await expect(page.getByRole("img", { name: /^Batteri 62\s%/ })).toBeVisible();
  await expect(page.getByText("Ingen bil tilkoblet")).toHaveCount(0);
});

test("Aktivitet leaves out the automatic stop after a plug-in; debug mode shows it (D63)", async ({ page }) => {
  await preset(page, "Ingen bil tilkoblet");
  await mockButton(page, "Koble til bil");
  await tick(page);
  await page.goto("/history?tab=activity");
  await expect(page.getByText("Bil koblet til").first()).toBeVisible();
  await expect(page.getByText("Automatisk lading stoppet (ingen plan)")).toHaveCount(0);
  await expect(page.getByText("Lading startet", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Lading stoppet", { exact: true })).toHaveCount(0);
  // Debug mode (Innstillinger → System) shows the charger's own events again
  await page.evaluate(() => localStorage.setItem("zaptec-debug-enabled", "1"));
  await page.reload();
  await expect(page.getByText("Automatisk lading stoppet (ingen plan)").first()).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("zaptec-debug-enabled"));
});

test("Lad nå started twice is one session, and Stopp records its energy (D62)", async ({ page }) => {
  await preset(page, "Tilkoblet – ingen plan");
  // Earlier tests leave their own sessions and starts today: count from here.
  const sessionRows = page.locator("li").filter({ hasText: /I dag ·/ }).filter({ hasText: "Lad nå" }).filter({ hasText: /1,\d kWh/ });
  const startRows = page.locator("li").filter({ hasText: "Startet manuelt" }).filter({ hasText: /i dag/ });
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "Historikk" })).toBeVisible();
  const sessionsBefore = await sessionRows.count();
  await page.goto("/history?tab=activity");
  await expect(page.getByRole("heading", { name: "Historikk" })).toBeVisible();
  const startsBefore = await startRows.count();

  await page.goto("/");
  await page.getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  // A second start (the push action) while it's already charging
  await page.goto("/?action=charge-now");
  await page.getByRole("dialog", { name: "Lade nå?" }).getByRole("button", { name: "Lad nå" }).click();
  await expect(page.getByRole("button", { name: "Stopp lading" })).toBeVisible();
  // One kWh in, then stop from the app -- no tick in between
  await mockButton(page, "+1 kWh");
  await page.goto("/");
  await page.getByRole("button", { name: "Stopp lading" }).click();
  await page.getByRole("alertdialog", { name: "Stoppe ladingen?" }).getByRole("button", { name: "Stopp lading" }).click();
  await expect(page.getByText("Lading stoppet")).toBeVisible();
  await page.goto("/history");
  await expect(sessionRows).toHaveCount(sessionsBefore + 1);
  // The double start shows once in Aktivitet too
  await page.goto("/history?tab=activity");
  await expect(startRows).toHaveCount(startsBefore + 1);
});
