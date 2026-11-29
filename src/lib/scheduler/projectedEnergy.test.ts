import { describe, expect, it } from "vitest";
import { ChargerOperationMode } from "@/lib/zaptec/constants";
import { PROJECTION_MAX_KWH, parseZaptecTimestamp, reachedWithLag, unreportedKwh } from "./projectedEnergy";

// D96: the lag-aware completion check (Zaptec's 553 reports energy minutes late).
const now = new Date("2026-11-26T06:55:20Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const drawing = (kw: number, reportedMinAgo: number | null, drawingMin: number | null = 60) => ({
  operationMode: ChargerOperationMode.Charging,
  instantPowerWatts: kw * 1000,
  sessionEnergyObservedAt: reportedMinAgo == null ? null : ago(reportedMinAgo),
  chargeDurationSeconds: drawingMin == null ? null : drawingMin * 60,
});

describe("unreportedKwh after a pause (review of D96)", () => {
  it("counts only the time drawing since the restart, not the pause", () => {
    // 553 last reported at the pause 2 h ago; the car restarted 1 min ago.
    expect(unreportedKwh(drawing(4.4, 120, 1), now)).toBeCloseTo(4.4 / 60, 6);
    expect(reachedWithLag({ deliveredKwh: 10, targetKwh: 10.8, state: drawing(4.4, 120, 1), now })).toBe(false);
  });
  it("unknown drawing time means no projection", () => {
    expect(unreportedKwh(drawing(4.4, 5, null), now)).toBe(0);
  });
});

describe("unreportedKwh / reachedWithLag (D96)", () => {
  it("26 Nov: 553 said 18.9 kWh 3 min ago at 4.3 kW -> ~19.1, so a 19.04 target completes now instead of at 19.48", () => {
    expect(unreportedKwh(drawing(4.3, 3), now)).toBeCloseTo(4.3 * (3 / 60), 6);
    expect(reachedWithLag({ deliveredKwh: 18.9, targetKwh: 19.04, state: drawing(4.3, 3), now })).toBe(true);
    expect(reachedWithLag({ deliveredKwh: 18.9, targetKwh: 19.04, state: drawing(4.3, 1), now })).toBe(false);
  });

  it("a stale 553 (> 15 min) adds at most 15 min of power, and never more than 1 kWh", () => {
    expect(unreportedKwh(drawing(2, 40), now)).toBeCloseTo(2 * 0.25, 6); // 15 min at 2 kW
    expect(unreportedKwh(drawing(7.4, 40), now)).toBe(PROJECTION_MAX_KWH); // 15 min at 7.4 kW = 1.85 -> 1
    expect(reachedWithLag({ deliveredKwh: 10, targetKwh: 11.01, state: drawing(7.4, 60), now })).toBe(false);
  });

  it("not drawing, no 553 timestamp or no power: no projection", () => {
    expect(unreportedKwh({ operationMode: ChargerOperationMode.StoppedOrIdle, instantPowerWatts: 0, sessionEnergyObservedAt: ago(5) }, now)).toBe(0);
    expect(unreportedKwh({ operationMode: ChargerOperationMode.Charging, instantPowerWatts: 200, sessionEnergyObservedAt: ago(5) }, now)).toBe(0); // ≤ 0.3 kW
    expect(unreportedKwh(drawing(4.3, null), now)).toBe(0);
    expect(unreportedKwh({ operationMode: ChargerOperationMode.Charging, instantPowerWatts: null, sessionEnergyObservedAt: ago(5) }, now)).toBe(0);
    expect(unreportedKwh(drawing(4.3, -2), now)).toBe(0); // a timestamp ahead of the clock adds nothing
    expect(reachedWithLag({ deliveredKwh: 5, targetKwh: null, state: drawing(4.3, 5), now })).toBe(false);
  });

  it("parses Zaptec's zone-less UTC timestamps", () => {
    expect(parseZaptecTimestamp("2026-11-26T16:48:55.387")?.toISOString()).toBe("2026-11-26T16:48:55.387Z");
    expect(parseZaptecTimestamp("2026-11-26T16:48:55Z")?.toISOString()).toBe("2026-11-26T16:48:55.000Z");
    expect(parseZaptecTimestamp(null)).toBeNull();
    expect(parseZaptecTimestamp("nonsense")).toBeNull();
  });
});
