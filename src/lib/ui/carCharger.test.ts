import { describe, expect, it } from "vitest";
import { activePowerSource, axisTicks, batterySeries, carConnection, odometerSeries, plotDays, circuitLimit, isoWeek, kmBetween, kwhPer100Km, odometerAt, powerSpread, weeklyKm } from "./carCharger";
import { smartPreview } from "./smartPreview";

describe("activePowerSource", () => {
  it("follows estimateChargingPlan's order", () => {
    expect(activePowerSource({ instantPowerWatts: 7100, maxPowerKw: 11 }, 7.1)).toBe("observed");
    expect(activePowerSource({ instantPowerWatts: 0, maxPowerKw: 11 }, 7.1)).toBe("learned");
    expect(activePowerSource({ instantPowerWatts: null, maxPowerKw: 11 }, null)).toBe("circuit");
    expect(activePowerSource({ instantPowerWatts: null, maxPowerKw: null }, null)).toBe("default");
    expect(activePowerSource(null, null)).toBe("default");
  });
});

describe("circuitLimit", () => {
  it("counts the MaxPhases bits and works back to amps", () => {
    expect(circuitLimit({ maxPowerKw: 11.04, rawObservations: { "520": "7" } })).toEqual({ amps: 16, phases: 3 });
    expect(circuitLimit({ maxPowerKw: 7.36, rawObservations: { "520": "1" } })).toEqual({ amps: 32, phases: 1 });
  });
  it("is null when unknown", () => {
    expect(circuitLimit({ maxPowerKw: null, rawObservations: { "520": "7" } })).toBeNull();
    expect(circuitLimit({ maxPowerKw: 11, rawObservations: null })).toBeNull();
    expect(circuitLimit(null)).toBeNull();
  });
});

describe("powerSpread", () => {
  it("min, max and the median (odd and even counts)", () => {
    expect(powerSpread([7.4, 6.8, 7.1])).toEqual({ min: 6.8, max: 7.4, median: 7.1 });
    expect(powerSpread([6, 8, 7, 9])).toEqual({ min: 6, max: 9, median: 7.5 });
    expect(powerSpread([])).toBeNull();
  });
});

describe("carConnection", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 20, h));
  it("connected since the latest plug-in", () => {
    expect(carConnection([{ type: "unplugged", at: at(8) }, { type: "plugged_in", at: at(18) }])).toEqual({
      connected: true,
      pluggedInAt: at(18),
      unpluggedAt: null,
    });
  });
  it("unplugged, with the plug-in before it", () => {
    expect(
      carConnection([
        { type: "plugged_in", at: at(2) },
        { type: "unplugged", at: at(18) },
        { type: "plugged_in", at: at(10) },
      ]),
    ).toEqual({ connected: false, pluggedInAt: at(10), unpluggedAt: at(18) });
  });
  it("nothing known", () => {
    expect(carConnection([])).toEqual({ connected: false, pluggedInAt: null, unpluggedAt: null });
  });
});

describe("smartPreview", () => {
  const prices = { energyNokPerKwh: 0.5, gridDayNokPerKwh: 0.464, gridNightNokPerKwh: 0.314 };
  // Wednesday 18 Nov 2026, 15:00 Oslo (14:00 UTC); ready 07:30 Thursday.
  const now = new Date("2026-11-18T14:00:00Z");
  const base = {
    now,
    targetPercent: 80,
    readyByWeekday: "07:30",
    readyByWeekend: "10:00",
    capacityKwh: 46,
    learnedPowerKw: 7,
    maxPowerKw: 11,
    prices,
  };

  it("plans the cheap night window, never the evening peak", () => {
    const p = smartPreview({ ...base, socPercent: 62 });
    expect(p.readyByIso).toBe("2026-11-19T06:30:00.000Z");
    expect(p.window).not.toBeNull();
    // 8.3 kWh at 7 kW ≈ 1 h 11 min, latest night hours before 07:30 minus day rate from 06:00
    expect(Date.parse(p.window!.startIso)).toBeGreaterThanOrEqual(Date.parse("2026-11-18T21:00:00Z"));
    expect(Date.parse(p.window!.endIso)).toBeLessThanOrEqual(Date.parse("2026-11-19T06:30:00Z"));
    expect(p.window!.costNok).toBeGreaterThan(0);
  });

  it("no window when already at the target", () => {
    expect(smartPreview({ ...base, socPercent: 85 }).window).toBeNull();
  });
});

describe("Bil: Kjøring (D94)", () => {
  const at = (iso: string) => new Date(iso);
  const odo = (iso: string, km: number | null) => ({ at: at(iso), odometerKm: km });
  const readings = [
    odo("2026-11-01T07:00:00Z", 1000),
    odo("2026-11-08T19:00:00Z", 1100),
    odo("2026-11-09T07:00:00Z", 1100),
    odo("2026-11-10T19:00:00Z", 1180),
    odo("2026-11-12T19:00:00Z", null),
    odo("2026-11-16T19:00:00Z", 1250),
  ];

  it("odometerAt and kmBetween use the last reading before each end", () => {
    expect(odometerAt(readings, at("2026-11-09T00:00:00Z"))).toBe(1100);
    expect(odometerAt(readings, at("2026-10-01T00:00:00Z"))).toBeNull();
    // Week of Mon 9 Nov: from 1100 (before) to 1180 (last inside).
    expect(kmBetween(readings, at("2026-11-08T23:00:00Z"), at("2026-11-15T23:00:00Z"))).toBe(80);
    // No reading inside: null; no reading before: the first one inside is the start.
    expect(kmBetween(readings, at("2026-11-20T00:00:00Z"), at("2026-11-27T00:00:00Z"))).toBeNull();
    expect(kmBetween(readings, at("2026-10-30T00:00:00Z"), at("2026-11-09T00:00:00Z"))).toBe(100);
  });

  it("weeklyKm: one entry per week, oldest first, ISO week numbers, the current week last", () => {
    const weekStarts = ["2026-11-02", "2026-11-09", "2026-11-16"].map((key) => ({ key, at: at(`${key}T00:00:00+01:00`) }));
    const weeks = weeklyKm(readings, weekStarts, at("2026-11-18T12:00:00Z"));
    expect(weeks.map((w) => [w.week, w.km, w.current])).toEqual([
      [45, 100],
      [46, 80],
      [47, 70],
    ].map(([week, km], i) => [week, km, i === 2]));
    expect(isoWeek("2026-12-28")).toBe(53);
    expect(isoWeek("2027-01-04")).toBe(1);
  });

  it("kwhPer100Km: each charge refills the km since the previous one; null under 50 km", () => {
    const charges = [
      { startedAt: at("2026-11-08T22:00:00Z"), endedAt: at("2026-11-09T05:00:00Z"), kwh: 20 },
      { startedAt: at("2026-11-12T22:00:00Z"), endedAt: at("2026-11-13T03:00:00Z"), kwh: 12 },
      { startedAt: at("2026-11-17T22:00:00Z"), endedAt: at("2026-11-18T02:00:00Z"), kwh: 11 },
    ];
    // 1100 -> 1180 (80 km, 12 kWh), 1180 -> 1250 (70 km, 11 kWh): 23 kWh / 150 km.
    const c = kwhPer100Km(charges, readings)!;
    expect(c.km).toBe(150);
    expect(c.value).toBeCloseTo((23 / 150) * 100, 6);
    expect(kwhPer100Km(charges.slice(0, 1), readings)).toBeNull();
    expect(kwhPer100Km([], [])).toBeNull();
    expect(kwhPer100Km(charges.slice(0, 2), [odo("2026-11-01T00:00:00Z", 1000), odo("2026-11-10T00:00:00Z", 1030)])).toBeNull();
  });
});

describe("kwhPer100Km: back-to-back charges (D94 review)", () => {
  it("a charge with < 1 km since the previous one adds no kWh", () => {
    const at = (iso: string) => new Date(iso);
    const readings = [
      { at: at("2026-11-01T00:00:00Z"), odometerKm: 1000 },
      { at: at("2026-11-05T00:00:00Z"), odometerKm: 1100 },
    ];
    const charges = [
      { startedAt: at("2026-11-01T01:00:00Z"), endedAt: at("2026-11-01T05:00:00Z"), kwh: 10 },
      { startedAt: at("2026-11-05T01:00:00Z"), endedAt: at("2026-11-05T05:00:00Z"), kwh: 15 },
      // A top-up right after, no driving: its 3 kWh isn't driving energy.
      { startedAt: at("2026-11-05T06:00:00Z"), endedAt: at("2026-11-05T07:00:00Z"), kwh: 3 },
    ];
    expect(kwhPer100Km(charges, readings)).toEqual({ value: 15, km: 100, kwh: 15 });
  });
});

describe("Bil: the car's readings as plots (D97)", () => {
  const at = (iso: string) => new Date(iso);
  const row = (battery: number | null, bAt: string | null, km: number | null, kAt: string | null, created: string) => ({
    batteryPercent: battery,
    batteryReportedAt: bAt ? at(bAt) : null,
    odometerKm: km,
    odometerReportedAt: kAt ? at(kAt) : null,
    createdAt: at(created),
  });
  const rows = [
    row(41, "2026-11-25T12:30:35Z", 36796.1, "2026-11-25T12:30:35Z", "2026-11-25T12:33:21Z"),
    // Odometer-only delivery: the battery value and time are carried forward.
    row(41, "2026-11-25T12:30:35Z", 36830, "2026-11-25T18:00:00Z", "2026-11-25T18:01:00Z"),
    // Battery-only delivery: the odometer is carried forward.
    row(92, "2026-11-26T06:55:53Z", 36830, "2026-11-25T18:00:00Z", "2026-11-26T06:58:20Z"),
    row(null, null, 36900, "2026-11-26T09:00:00Z", "2026-11-26T09:01:00Z"),
  ];

  it("one point per report time, carried-forward repeats dropped, oldest first", () => {
    expect(batterySeries(rows)).toEqual([
      { at: at("2026-11-25T12:30:35Z"), value: 41 },
      { at: at("2026-11-26T06:55:53Z"), value: 92 },
    ]);
    expect(odometerSeries(rows)).toEqual([
      { at: at("2026-11-25T12:30:35Z"), value: 36796.1 },
      { at: at("2026-11-25T18:00:00Z"), value: 36830 },
      { at: at("2026-11-26T09:00:00Z"), value: 36900 },
    ]);
    expect(batterySeries([])).toEqual([]);
  });

  it("plotDays: 7 / 30 / 90, else 30", () => {
    expect(plotDays("7")).toBe(7);
    expect(plotDays("90")).toBe(90);
    expect(plotDays(undefined)).toBe(30);
    expect(plotDays("14")).toBe(30);
  });

  it("axisTicks: daily over 7 days, weekly over 30, ~monthly over 90, ending today", () => {
    const now = at("2026-11-29T12:00:00Z");
    const back = (d: number) => new Date(now.getTime() - d * 86_400_000);
    expect(axisTicks(back(7), now, 7)).toHaveLength(8);
    const month = axisTicks(back(30), now, 30);
    expect(month).toHaveLength(5);
    expect(month.at(-1)).toEqual(now);
    expect(axisTicks(back(90), now, 90)).toHaveLength(4);
  });
});
