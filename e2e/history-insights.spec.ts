import { expect, test } from "@playwright/test";
import { SMOKE, setupMockServer } from "./support/mock";

// Historikk, Innsikt and the price settings that feed them, on the seed's
// ~8 weeks of history. The tests that change settings come last.
// Mock mode only -- nothing here can reach a real charger.

setupMockServer();

const osloNow = () => {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number);
  const name = new Intl.DateTimeFormat("nb-NO", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 15)));
  return { year: y, month: m, monthName: name.charAt(0).toUpperCase() + name.slice(1) };
};

test("Historikk: Økter, Planer and Aktivitet, grouped by week and month; Se alle opens Aktivitet", SMOKE, async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "Historikk" })).toBeVisible();
  await expect(page.getByText("Denne uken", { exact: true })).toBeVisible();
  await expect(page.getByText("Forrige uke", { exact: true })).toBeVisible();
  await expect(page.getByText("Oktober", { exact: true }).first()).toBeVisible();
  // Design 6c: rows start with the car's short name
  await expect(page.getByText(/^Mokka-e · \d+ → \d+\s%$/).first()).toBeVisible();

  await page.getByRole("link", { name: "Planer" }).click();
  await expect(page).toHaveURL(/tab=plans/);
  await expect(page.getByText("Denne uken", { exact: true })).toBeVisible();
  await expect(page.getByText("Forrige uke", { exact: true })).toBeVisible();
  // Older plans sit in month rows that open
  const october = page.locator("details").filter({ hasText: /^Oktober/ });
  await expect(october.getByText(/^(\d+ planer|1 plan)/)).toBeVisible();
  await october.locator("summary").click();
  await expect(october.getByText("Fullført").first()).toBeVisible();

  await page.getByRole("link", { name: "Aktivitet" }).click();
  await expect(page).toHaveURL(/tab=activity/);
  await expect(page.getByText("Denne uken", { exact: true })).toBeVisible();
  await expect(page.getByText(/^(\d+ hendelser|1 hendelse)/).first()).toBeVisible();
  await expect(page.getByText("Bil koblet til").first()).toBeVisible();

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Se alle" })).toHaveAttribute("href", "/history?tab=activity");
});

test("Innsikt: KPIs, per person, car chip and the Kjøring card; last month", SMOKE, async ({ page }) => {
  await page.goto("/insights");
  await expect(page.getByText("Energi hittil")).toBeVisible();
  await expect(page.getByText("Kostnad hittil")).toBeVisible();
  await expect(page.getByText("Per person")).toBeVisible();
  // 6c: car chip and Kjøring from the odometer
  await expect(page.getByText("Opel Mokka-e", { exact: true })).toBeVisible();
  await expect(page.getByText("Gjestelading telles separat")).toBeVisible();
  const drive = page.getByRole("region", { name: "Kjøring" });
  await expect(drive.getByText(/^km-stand [\d\s ]+ · målt /)).toBeVisible();
  await expect(drive.getByText(/^kjørt i /)).toBeVisible();
  await expect(drive.getByText(/^\d+,\d km\/kWh$/)).toBeVisible();
  await expect(drive.getByText(/^\d+,\d\d kWh\/mil$/)).toBeVisible();
  await expect(drive.getByText(/^ca\. \d+,\d\d kr\/mil$/)).toBeVisible();
  // D97 (moved from Innstillinger → Bil): km per week and home charging per 100 km.
  const bars = drive.getByTestId("week-bars").getByRole("listitem");
  await expect(bars).toHaveCount(6);
  await expect(bars.last()).toHaveAttribute("aria-label", /^Uke \d+: ([\d\s]+ km|ingen måling)$/);
  await expect(drive.getByText("Km per uke")).toBeVisible();
  await expect(drive.getByTestId("home-consumption")).toHaveText(
    /^Lading hjemme: ca\. \d+,\d kWh\/100 km over [\d\s]+ km \(strøm fra veggen, med ladetap\)\.$/,
  );
  // The seed's one charge elsewhere is 20 days back, so in this month or the
  // last: it's left out and counted in that month's footnote. (This used to
  // check last month only, and passed after the 21st only because it read
  // this month's card before the navigation finished.)
  const awayCharge = /lading et annet sted er holdt utenfor/;
  const monthKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit" }).format(d);
  const awayThisMonth = monthKey(new Date(Date.now() - 20 * 24 * 3600_000)) === monthKey(new Date());
  if (awayThisMonth) await expect(drive.getByText(awayCharge)).toBeVisible();
  // Last month: a guest session
  await page.getByRole("link", { name: "Forrige måned" }).click();
  await expect(page).toHaveURL(/month=\d{4}-\d{2}/);
  await expect(page.getByText("Gjest", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Kjøring" }).getByText(awayCharge)).toHaveCount(awayThisMonth ? 0 : 1);
});

test("Innsikt 6d: Måned | År control, year KPIs, 12 month bars and the year's Kjøring", async ({ page }) => {
  const now = osloNow();
  await page.goto("/insights");
  const period = page.getByRole("navigation", { name: "Periode" });
  await expect(period.getByRole("link", { name: "Måned" })).toHaveAttribute("aria-current", "page");
  await period.getByRole("link", { name: "År" }).click();
  await expect(page).toHaveURL(new RegExp(`year=${now.year}$`));
  await expect(period.getByRole("link", { name: "År" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText(String(now.year), { exact: true })).toBeVisible();
  await expect(page.getByText("Energi i år")).toBeVisible();
  await expect(page.getByText("Kostnad i år")).toBeVisible();
  await expect(page.getByText(/^snitt \d+,\d\d kr\/kWh$/)).toBeVisible();
  if (now.month >= 3) {
    // The seeded Lad nå sessions a year back; U+202F before % (owner, 2026-11-13)
    await expect(page.getByText(new RegExp(`^[+−±]\\d+\\u202F% mot jan\\.–\\S+ ${now.year - 1}$`))).toBeVisible();
  }
  await expect(page.getByRole("heading", { name: "kWh per måned", exact: true })).toBeVisible();
  const bars = page.getByRole("list", { name: `Energi per måned i ${now.year}` });
  await expect(bars.getByRole("listitem")).toHaveCount(12);
  await expect(bars.getByRole("link")).toHaveCount(now.month); // later months can't be opened
  await expect(page.getByText("Trykk for å se måneden", { exact: true })).toBeVisible();
  await expect(page.getByText(`${now.monthName} er ikke ferdig ennå (stiplet).`, { exact: true })).toBeVisible();
  await expect(page.getByText("Per person")).toBeVisible();
  await expect(page.getByText("Roger", { exact: true })).toBeVisible();

  const drive = page.getByRole("region", { name: "Kjøring" });
  await expect(drive.getByText("kjørt i år")).toBeVisible();
  await expect(drive.getByText(/^\d+,\d km\/kWh$/)).toBeVisible();
  await expect(drive.getByText("km/kWh per måned")).toBeVisible();
  await expect(drive.getByRole("img", { name: `Kilometer per kWh per måned i ${now.year}` })).toBeVisible();
  if (now.month >= 3) {
    // The seed drives at ~6,2 km/kWh, and colder at ~5,4 in the last 30 days.
    // (Needs the seed's car readings as they are: picking "Ingen bil tilkoblet"
    // twice used to stack extra km on them -- fixed in presets.ts.)
    await expect(drive.getByText(/^Lavest \S+ \d+,\d$/)).toBeVisible();
    await expect(drive.getByText(/^Høyest \S+ \d+,\d$/)).toBeVisible();
  }
  await expect(drive.getByText("Kaldt vær gir høyere forbruk. Måneder med for lite data er utelatt fra kurven.")).toBeVisible();

  // No "Neste år" in the current year; a bar opens its month in the month view
  await expect(page.getByRole("link", { name: "Neste år" })).toHaveCount(0);
  await bars.getByRole("link", { name: new RegExp(`^${now.monthName}: `) }).click();
  await expect(page).toHaveURL(/\/insights$/);
  await expect(page.getByText("Energi hittil")).toBeVisible();
});

test("Innsikt 6d: ‹ › step by year; a past year names the year and hides a comparison without data", async ({ page }) => {
  const now = osloNow();
  await page.goto(`/insights?year=${now.year}`);
  await page.getByRole("link", { name: "Forrige år" }).click();
  await expect(page).toHaveURL(new RegExp(`year=${now.year - 1}$`));
  await expect(page.getByText(`Energi ${now.year - 1}`)).toBeVisible();
  await expect(page.getByText(`Kostnad ${now.year - 1}`)).toBeVisible();
  await expect(page.getByText(/ mot jan\./)).toHaveCount(0); // nothing two years back
  await expect(page.getByText(/er ikke ferdig ennå/)).toHaveCount(0);
  const bars = page.getByRole("list", { name: `Energi per måned i ${now.year - 1}` });
  await expect(bars.getByRole("link")).toHaveCount(12);
  // Måned from a past year opens its December
  await page.getByRole("navigation", { name: "Periode" }).getByRole("link", { name: "Måned" }).click();
  await expect(page).toHaveURL(new RegExp(`month=${now.year - 1}-12$`));
  await page.goto(`/insights?year=${now.year - 1}`);
  await page.getByRole("link", { name: "Neste år" }).click();
  await expect(page).toHaveURL(new RegExp(`year=${now.year}$`));
  // A year in the future shows this year
  await page.goto(`/insights?year=${now.year + 3}`);
  await expect(page.getByText("Energi i år")).toBeVisible();
});

test("D70: sessions imported from Zaptec show in Historikk with the car's short name", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "Historikk" })).toBeVisible();
  await page.locator("details").evaluateAll((els) => els.forEach((el) => ((el as HTMLDetailsElement).open = true)));
  const rows = page.locator("li").filter({ hasText: "Mokka-e · Importert fra Zaptec" });
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByText("Zaptec", { exact: true })).toBeVisible();
  await expect(rows.first().getByText(/kWh$/)).toBeVisible();
  await expect(rows.first().getByText(/\d+ kr$/)).toBeVisible();
});

test("Innstillinger: price sources and the location name from Zaptec", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByText("Hentes fra Zaptec-kontoen – endres i Zaptec-appen")).toBeVisible();
  await expect(page.getByRole("button", { name: /Navn på stedet/ })).toHaveCount(0);
  await page.getByText("Hvor kommer tallene fra?").click();
  await expect(page.getByText(/Nettleie: Everket AS \(Notodden\) – 34,2 øre\/kWh, samme pris dag, natt og helg/)).toBeVisible();
  await expect(page.getByText(/Elvia/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: /nettleiepriser/ })).toHaveCount(0);
});

test("Logg ut asks first; Avbryt keeps you logged in", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: "Logg ut" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Logge ut?" });
  await expect(dialog.getByText(/Varsler på denne enheten slås av/)).toBeVisible();
  await dialog.getByRole("button", { name: "Avbryt" }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test("no console errors on the main screens", SMOKE, async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  for (const path of ["/", "/?sheet=plan", "/history", "/history?tab=plans", "/insights", "/settings"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  expect(errors).toEqual([]);
});

// ---- These change the household's prices: keep them last ----

test("Innstillinger: price change shows up in costs", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: /Pris per kWh/ }).click();
  await page.getByLabel("Pris per kWh").fill("1,00");
  await page.getByRole("button", { name: "Lagre" }).click();
  await expect(page.getByText("Strømprisen er lagret")).toBeVisible();
  await expect(page.getByText("1,00 kr/kWh")).toBeVisible();
  await page.goto("/insights");
  // Energy at 1,00 kr/kWh plus Everket nettleie
  await expect(page.getByText(/^strøm \d+ kr · nettleie \d+ kr$/)).toBeVisible();
});

test("nettleie: Everket rates by default, editable, and can be left out", async ({ page }) => {
  await page.goto("/settings");
  // D93: Everket AS (Notodden), 34,2 øre/kWh day and night
  await expect(page.getByText("0,34 kr/kWh")).toHaveCount(2);
  await page.goto("/insights");
  await expect(page.getByText(/^strøm \d+ kr · nettleie \d+ kr$/)).toBeVisible();
  await expect(page.getByText(/Norgespris \+ nettleie/)).toBeVisible();

  await page.goto("/settings");
  await page.getByRole("button", { name: /Nettleie dag/ }).click();
  await page.getByLabel(/Nettleie dag/).fill("0,40");
  await page.getByLabel(/Nettleie natt og helg/).fill("0,30");
  await page.getByRole("button", { name: "Lagre" }).click();
  await expect(page.getByText("Nettleie er lagret")).toBeVisible();
  await expect(page.getByText("0,40 kr/kWh")).toBeVisible();

  // Both empty = costs without nettleie
  await page.getByRole("button", { name: /Nettleie dag/ }).click();
  await page.getByLabel(/Nettleie dag/).fill("");
  await page.getByLabel(/Nettleie natt og helg/).fill("");
  await page.getByRole("button", { name: "Lagre" }).click();
  await expect(page.getByText("Nettleie er lagret")).toBeVisible();
  await page.goto("/insights");
  await expect(page.getByText(/Nettleie er ikke lagt inn/)).toBeVisible();
});
