import { describe, expect, it } from "vitest";
import { decideSmart, keepCurrentBlock, REPLAN_HOLD_MS, replanBlocksPercent, replanDecision, type ReplanInput, type SmartBlock } from "./smart";

// H2: a Smart re-plan must never switch the charger off in the block in
// progress, and a kW re-plan must not switch it on within 30 min -- so a
// re-plan every 10 min can't make pause/resume flip-flop (D64/D65).

const t0 = new Date("2026-11-20T23:00:00Z");
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const block = (from: number, to: number): SmartBlock => ({ start: at(from).toISOString(), end: at(to).toISOString() });
const inBlock = (blocks: SmartBlock[], now: Date) =>
  decideSmart({ blocks, now, deliveredKwh: 0, targetKwh: 100 }) === "charge";

describe("keepCurrentBlock", () => {
  it("keeps the block in progress and only fills the time after it", () => {
    const kept = keepCurrentBlock([block(0, 60), block(120, 180)], [block(30, 50), block(70, 100)], at(10), true);
    expect(kept).toEqual([block(0, 60), block(70, 100)]);
  });

  it("trims new blocks that overlap the block in progress", () => {
    expect(keepCurrentBlock([block(0, 60)], [block(40, 90)], at(10), true)).toEqual([block(0, 60), block(60, 90)]);
  });

  it("outside a block, a kW re-plan starts nothing for 30 min; a SoC re-plan may start now", () => {
    expect(keepCurrentBlock([block(60, 120)], [block(10, 40), block(35, 90)], at(10), true)).toEqual([block(40, 90)]);
    expect(keepCurrentBlock([block(60, 120)], [block(10, 40)], at(10), false)).toEqual([block(10, 40)]);
    expect(REPLAN_HOLD_MS).toBe(30 * 60_000);
  });
});

describe("no flip-flop across repeated re-plans", () => {
  it("a re-plan every 10 min with jumping kW never turns charging off mid-block or on within 30 min", () => {
    let blocks = [block(0, 90)];
    const changes: { minute: number; on: boolean }[] = [];
    let on = inBlock(blocks, at(0));
    for (let minute = 1; minute <= 300; minute++) {
      const now = at(minute);
      if (minute % 10 === 0) {
        // A planner whose answer jumps with the measured kW: short blocks that
        // start/end around now, alternating -- the worst case for flapping.
        const fresh = minute % 20 === 0 ? [block(minute + 5, minute + 25)] : [block(minute - 5, minute + 3), block(minute + 40, minute + 60)];
        const before = inBlock(blocks, now);
        blocks = keepCurrentBlock(blocks, fresh, now, true);
        expect(inBlock(blocks, now)).toBe(before); // the re-plan itself never flips "now"
      }
      const next = inBlock(blocks, now);
      if (next !== on) changes.push({ minute, on: next });
      on = next;
    }
    // Every on->off and off->on is at least 30 min after the previous change, except a block's planned end.
    for (let i = 1; i < changes.length; i++) {
      if (changes[i].on) expect(changes[i].minute - changes[i - 1].minute).toBeGreaterThanOrEqual(30);
    }
  });
});

describe("keepCurrentBlock while charging past the last block", () => {
  it("keeps the old blocks, so a kW re-plan never pauses a late car", () => {
    const old = [block(0, 60)];
    const now = at(90); // last block ended, still short of the target, car charging
    expect(inBlock(old, now)).toBe(true); // afterLast -> charge
    const kept = keepCurrentBlock(old, [block(100, 160)], now, true, true);
    expect(kept).toEqual(old);
    expect(inBlock(kept, now)).toBe(true);
  });

  it("not charging: the 30 min hold-off still applies", () => {
    const kept = keepCurrentBlock([block(0, 60)], [block(95, 160)], at(90), true, false);
    expect(Date.parse(kept[0].start)).toBe(at(90).getTime() + REPLAN_HOLD_MS);
  });
});

// D91: the 25-26 Nov Smart charge (80 % target) that went to 92 %. Production
// row 2f4a89d2: planned 25 Nov 12:29:10Z from 44 % (16.6 kWh at 0.46 kWh/%,
// 3.58 kW); the car's 41 % reading (OEM 12:30:35Z, taken before any charging)
// arrived after the plan; charging started 26 Nov 02:22:12Z; the stored
// re-plan is 03:23:10Z (04:23 Oslo): powerKw 4.304129, socAtPlan 48.013,
// deliveredAtPlan 4.34, target 19.04 kWh.
describe("replanDecision: the 25-26 Nov re-plan (D91)", () => {
  const KPP = 0.46;
  const plannedAt = new Date("2026-11-25T12:29:10.605Z");
  const startedAt = new Date("2026-11-26T02:22:12.862Z");
  const reading = { percent: 41, oemUpdatedAt: new Date("2026-11-25T12:30:35Z") };
  const tick1 = { now: new Date("2026-11-26T02:38:00Z"), delivered: 1.114, observedKw: 4.28, chargingSeconds: 15 * 60 };
  const tick2 = { now: new Date("2026-11-26T03:23:10.211Z"), delivered: 4.34, observedKw: 4.304129, chargingSeconds: 3600 };
  const neededKwh = (soc: number, target = 80) => Math.max(0, Math.round((target - soc) * KPP * 10) / 10);

  // The 75518a2 rule, kept here to show it reproduces the stored numbers.
  function oldReplan(plan: { socAtPlan: number; deliveredAtPlan: number; powerKw: number; plannedAt: Date }, tick: typeof tick1) {
    const expected = plan.socAtPlan + (tick.delivered - plan.deliveredAtPlan) / KPP;
    let soc = expected;
    let power = plan.powerKw;
    let reason: string | null = null;
    if (reading.oemUpdatedAt > plan.plannedAt && Math.abs(reading.percent - expected) > 5) {
      soc = reading.percent;
      reason = "soc";
    }
    if (tick.chargingSeconds >= 600 && Math.abs(tick.observedKw - plan.powerKw) / plan.powerKw > 0.2) {
      power = tick.observedKw;
      reason ??= "kw";
    }
    return reason ? { socAtPlan: soc, deliveredAtPlan: tick.delivered, powerKw: power, plannedAt: tick.now, target: tick.delivered + neededKwh(soc) } : null;
  }

  it("the old rule reproduces production: 48.013 % / 4.34 kWh / 19.04 kWh", () => {
    const first = oldReplan({ socAtPlan: 44, deliveredAtPlan: 0, powerKw: 3.58, plannedAt }, tick1)!;
    // The plug-in reading, older than any charging, was compared with 44 % + 1.1 kWh charged since.
    expect(first.socAtPlan).toBe(41);
    const second = oldReplan(first, tick2)!;
    expect(second.socAtPlan).toBeCloseTo(48.01304347826087, 10);
    expect(second.deliveredAtPlan).toBe(4.34);
    expect(second.powerKw).toBe(4.304129);
    expect(second.target.toFixed(2)).toBe("19.04"); // 2.44 kWh more than the 16.6 the car needed
  });

  const input = (tick: typeof tick1, over: Partial<ReplanInput> = {}): ReplanInput => ({
    now: tick.now,
    plannedAt,
    socAtPlan: 44,
    deliveredAtPlan: 0,
    delivered: tick.delivered,
    kwhPerPercent: KPP,
    reading,
    // The reading was taken before this row started charging: at 0 kWh.
    deliveredAtReading: reading.oemUpdatedAt <= startedAt ? 0 : null,
    observedKw: tick.observedKw,
    chargingSeconds: tick.chargingSeconds,
    planPowerKw: 3.58,
    ...over,
  });

  it("fixed: the plug-in reading is compared at its own time (0 kWh): 41 vs 44 is within 5 points, no re-plan", () => {
    expect(replanDecision(input(tick1))).toBeNull();
  });

  it("fixed: the 04:23 kW re-plan only moves the blocks; the target stays 16.6 kWh", () => {
    const d = replanDecision(input(tick2))!;
    expect(d.reason).toBe("kw");
    expect(d.powerKw).toBe(4.304129);
    expect(d.retarget).toBe(false);
    expect(d.socPercent).toBeCloseTo(44 + 4.34 / KPP, 6); // 53.4 %: 44 % + the measured 4.34 kWh
    // Even if it were retargeted, delivered + needed would be the same 16.6 kWh.
    expect(Math.abs(4.34 + neededKwh(d.socPercent) - 16.6)).toBeLessThanOrEqual(0.1); // rounding only
  });

  it("a fresh reading during charging counts against the measured kWh at its time, and moves the target", () => {
    const now = new Date("2026-11-26T04:30:00Z");
    const fresh = { percent: 50, oemUpdatedAt: new Date("2026-11-26T04:00:00Z") };
    // Expected at the reading: 44 + 6.0 / 0.46 = 57 %; the car says 50 % -> re-plan from 50 % + energy since.
    const d = replanDecision(input({ ...tick2, now, delivered: 8.2 }, { reading: fresh, deliveredAtReading: 6.0, plannedAt: new Date("2026-11-26T03:00:00Z") }))!;
    expect(d.reason).toBe("soc");
    expect(d.retarget).toBe(true);
    expect(d.socPercent).toBeCloseTo(50 + (8.2 - 6.0) / KPP, 6);
    // Within 5 points at its time: nothing.
    expect(replanDecision(input({ ...tick2, now, delivered: 8.2, observedKw: 3.6 }, { reading: { ...fresh, percent: 55 }, deliveredAtReading: 6.0, plannedAt: new Date("2026-11-26T03:00:00Z") }))).toBeNull();
  });

  it("no measured energy at the reading's time: the reading is ignored (never an estimate)", () => {
    expect(replanDecision(input(tick1, { reading: { percent: 30, oemUpdatedAt: tick1.now }, deliveredAtReading: null }))).toBeNull();
  });

  it("at most once per 10 min", () => {
    expect(replanDecision(input(tick2, { plannedAt: new Date(tick2.now.getTime() - 9 * 60_000) }))).toBeNull();
  });
});

describe("replanBlocksPercent (D92 review)", () => {
  it("a kW re-plan sizes its blocks for target − delivered, even if kWh per % changed since the plan", () => {
    const decision = { retarget: false, socPercent: 53.4 };
    // Target 16.6 kWh, 4.34 in, now 0.41 kWh/% (was 0.46): blocks for 12.26 kWh, not (79 − 53.4) × 0.41 = 10.5.
    const soc = replanBlocksPercent({ decision, aimPercent: 79, targetKwh: 16.6, delivered: 4.34, kwhPerPercent: 0.41 });
    expect(Math.round((79 - soc) * 0.41 * 10) / 10).toBe(12.3);
    expect(replanBlocksPercent({ decision: { retarget: true, socPercent: 50 }, aimPercent: 79, targetKwh: 16.6, delivered: 4.34, kwhPerPercent: 0.41 })).toBe(50);
  });
});
