// D86: stop at the target from the car's own battery reading, and correct
// drift between the reading and what the plan expected. Pure, unit tested;
// the DB side is socTarget.server.ts.
//
// Never a source of start/pause commands (D64/D65): the only outcomes are
// "complete" (the caller ends the plan through its one terminal
// StopChargingFinal) and "retarget" (a new target kWh, written to the row,
// at most once per ADJUST_MIN_INTERVAL_MS and only for a reading newer than
// the last one acted on). Old readings, readings from before charging
// started and repeated identical readings give "none".

import { isDrawing, type StateLogPoint } from "./chargingSince";
import { median } from "./powerHistory";

/** A reading counts only if the car took it this long after charging started. */
export const READING_AFTER_START_MS = 2 * 60_000;
/** Correct the target when the reading is this many points off what we expected. */
export const DRIFT_POINTS = 5;
/** At most one correction per this interval (as maybeReplan). */
export const ADJUST_MIN_INTERVAL_MS = 10 * 60_000;

export interface BatteryReading {
  percent: number;
  oemUpdatedAt: Date;
}

/** Stored as soc_adjust on the row after a correction (the next one's baseline and rate limit). */
export interface SocAdjust {
  /** When the correction was made. */
  at: string;
  /** The reading it was made from (oemUpdatedAt). */
  readingAt: string;
  percent: number;
  /** Plan kWh delivered at the reading's time (estimated). */
  delivered: number;
}

export type ReadingAction =
  | { kind: "none"; why: string }
  /** Only ever from a measured reading at/over the target % -- never from drift arithmetic. */
  | { kind: "complete"; percent: number }
  | { kind: "retarget"; targetKwh: number; adjust: SocAdjust };

/** A drift correction lowers the target by at most this many points' worth at a time. */
export const MAX_LOWER_POINTS = 10;
/** A drift correction always leaves at least this many points' worth to charge. */
export const MIN_LEFT_POINTS = 1;

/**
 * kWh the car drew between `from` (the reading) and `to` (now), from the
 * measured state log: each row's power holds until the next row (the log
 * writes on any mode change or a > 0.3 kW step), counted only while drawing.
 * Null when no row is in force at `from` (no measured history to go on) --
 * then drift is skipped. Never a guess from today's power: after a pause or
 * a power change that guess was far too low (H1).
 */
export function drawnKwhBetween(rows: StateLogPoint[], from: Date, to: Date): number | null {
  const sorted = [...rows].sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  if (!sorted.some((r) => r.observedAt.getTime() <= from.getTime())) return null;
  let kwh = 0;
  for (let i = 0; i < sorted.length; i++) {
    const row = sorted[i];
    if (!isDrawing(row)) continue;
    const a = Math.max(row.observedAt.getTime(), from.getTime());
    const b = Math.min(sorted[i + 1]?.observedAt.getTime() ?? to.getTime(), to.getTime());
    if (b > a) kwh += row.powerKw! * ((b - a) / 3_600_000);
  }
  return kwh;
}

/** Plan kWh delivered at the reading's time: delivered now minus what was measured since. Null = unknown. */
export function deliveredAtReading(input: { deliveredKwh: number; drawnSinceKwh: number | null; floor: number }): number | null {
  if (input.drawnSinceKwh == null) return null;
  return Math.min(input.deliveredKwh, Math.max(input.floor, input.deliveredKwh - input.drawnSinceKwh));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function readingDecision(input: {
  reading: BatteryReading | null;
  /** When charging started for this plan/session; null = it hasn't. */
  chargingStartedAt: Date | null;
  targetPercent: number | null;
  /** The plan's starting % (the drift baseline before any correction); null = unknown. */
  startPercent: number | null;
  deliveredKwh: number;
  /** See deliveredAtReading; null = no measured history, so no drift correction. */
  deliveredAtReadingKwh: number | null;
  /**
   * The % the target kWh aims at (D92: a point under targetPercent); the
   * drift baseline and the new target use it. targetPercent stays the % a
   * reading must reach to complete. Defaults to targetPercent.
   */
  aimPercent?: number;
  /** The current target kWh; null = none (charge until the car stops). */
  targetKwh: number | null;
  kwhPerPercent: number;
  lastAdjust: SocAdjust | null;
  /** False for Smart rows: maybeReplan re-plans their blocks instead. */
  allowRetarget: boolean;
  now: Date;
}): ReadingAction {
  const { reading, chargingStartedAt, targetPercent, kwhPerPercent: kpp } = input;
  if (!reading || targetPercent == null) return { kind: "none", why: "no reading or target" };
  if (!chargingStartedAt) return { kind: "none", why: "not started" };
  if (reading.oemUpdatedAt.getTime() <= chargingStartedAt.getTime() + READING_AFTER_START_MS) {
    return { kind: "none", why: "reading from before charging started" };
  }
  if (reading.percent >= targetPercent) return { kind: "complete", percent: reading.percent };
  if (!input.allowRetarget || kpp <= 0) return { kind: "none", why: "no retarget" };

  const last = input.lastAdjust;
  if (last && reading.oemUpdatedAt.getTime() <= Date.parse(last.readingAt)) return { kind: "none", why: "reading already used" };
  if (last && input.now.getTime() - Date.parse(last.at) < ADJUST_MIN_INTERVAL_MS) return { kind: "none", why: "rate limited" };

  const atReading = input.deliveredAtReadingKwh;
  if (atReading == null) return { kind: "none", why: "no measured energy at the reading" };
  const baseline = last
    ? { percent: last.percent, delivered: last.delivered }
    : input.startPercent != null
      ? { percent: input.startPercent, delivered: 0 }
      : null;
  // No baseline and no target yet (automatic session opened without a reading): the first fresh reading sets one.
  if (baseline) {
    const expected = baseline.percent + (atReading - baseline.delivered) / kpp;
    if (Math.abs(reading.percent - expected) <= DRIFT_POINTS) return { kind: "none", why: "within drift" };
  } else if (input.targetKwh != null) {
    return { kind: "none", why: "no baseline" };
  }

  const wanted = atReading + ((input.aimPercent ?? targetPercent) - reading.percent) * kpp;
  const ceiling = atReading + (100 - reading.percent) * kpp;
  let targetKwh = Math.min(wanted, ceiling);
  // Drift never ends a plan (only a measured reading >= target does): it
  // lowers the target by at most MAX_LOWER_POINTS' worth per correction and
  // always leaves at least MIN_LEFT_POINTS' worth to charge.
  if (input.targetKwh != null) targetKwh = Math.max(targetKwh, input.targetKwh - MAX_LOWER_POINTS * kpp);
  targetKwh = round2(Math.max(targetKwh, input.deliveredKwh + MIN_LEFT_POINTS * kpp));
  if (input.targetKwh != null && Math.abs(targetKwh - input.targetKwh) < 0.05) return { kind: "none", why: "same target" };
  return {
    kind: "retarget",
    targetKwh,
    adjust: {
      at: input.now.toISOString(),
      readingAt: reading.oemUpdatedAt.toISOString(),
      percent: reading.percent,
      delivered: round2(atReading),
    },
  };
}


// --- Learned kWh per battery % (D86, reworked in D92) --------------------------

export const KWH_PER_PERCENT_SAMPLES = 10;
export const KWH_PER_PERCENT_MIN_SAMPLES = 3;
/** Fewer points than this between the readings is too coarse (1 % steps) to learn from. */
export const MIN_DELTA_PERCENT = 5;
/** The "before" reading: the latest one at most this long before charging started… */
export const BEFORE_MAX_MS = 24 * 3_600_000;
/** …or this soon after it (the car often reports as charging begins: ≤ ~0.4 kWh in). */
export const BEFORE_GRACE_MS = 5 * 60_000;
/** The "after" reading: the first one at most this long after the charge ended. */
export const AFTER_MAX_MS = 3 * 3_600_000;
/** No driving in between: the odometer moved at most this much (≈ 0.3 kWh, under the 1 % reading step). */
export const MAX_DRIVEN_KM = 2;
/** Without an odometer on both readings, only the old ±90 min bracket counts. */
export const NO_ODOMETER_MAX_MS = 90 * 60_000;
/** Newer samples weigh more (battery temperature changes with the season): a sample's weight halves every this many days. */
export const SAMPLE_HALF_LIFE_DAYS = 14;
/** Plans aim this many points under the target %, so they land just under rather than over (D92). */
export const AIM_UNDER_POINTS = 1;

/** The % a plan aims at for a target: a point under, except at 100 % (a full charge stays full). */
export function aimPercent(targetPercent: number): number {
  return targetPercent >= 100 ? targetPercent : targetPercent - AIM_UNDER_POINTS;
}

export interface KwhPerPercentSample {
  /** Wall kWh the charge delivered (measured). */
  kwh: number;
  deltaPercent: number;
  /** When the charge ended; with `now`, newer samples weigh more. */
  endedAt?: Date;
}

/** A car reading with the odometer of the same delivery (null when it had none). */
export interface CarReadingPoint {
  percent: number;
  at: Date;
  odometerKm: number | null;
}

/**
 * Weighted median. No sample decides alone: each weight is capped at the sum
 * of the others (with few samples the newest would otherwise simply win).
 * When the cumulative weight lands exactly on half, the two middle values are
 * averaged, as an ordinary median does.
 */
export function weightedMedian(items: { value: number; weight: number }[]): number {
  const total = items.reduce((sum, i) => sum + i.weight, 0);
  const capped = items.map((i) => ({ value: i.value, weight: Math.min(i.weight, total - i.weight) }));
  const sorted = capped.sort((a, b) => a.value - b.value);
  const half = sorted.reduce((sum, i) => sum + i.weight, 0) / 2;
  const eps = 1e-9 * Math.max(1, half);
  let acc = 0;
  for (let k = 0; k < sorted.length; k++) {
    acc += sorted[k].weight;
    if (Math.abs(acc - half) <= eps && k + 1 < sorted.length) return (sorted[k].value + sorted[k + 1].value) / 2;
    if (acc > half) return sorted[k].value;
  }
  return sorted[sorted.length - 1].value;
}

/**
 * kWh from the wall per battery %: the median of the newest
 * KWH_PER_PERCENT_SAMPLES samples, with at least KWH_PER_PERCENT_MIN_SAMPLES,
 * clamped to [0.8, 1.2] × capacity/100. Otherwise capacity/100. With `now`
 * and dated samples the median is weighted toward recent charges (half-life
 * SAMPLE_HALF_LIFE_DAYS). `samples` newest first.
 */
export function learnKwhPerPercent(samples: KwhPerPercentSample[], capacityKwh: number, now?: Date): number {
  const nominal = capacityKwh / 100;
  const usable = samples.filter((s) => s.kwh > 0 && s.deltaPercent >= MIN_DELTA_PERCENT).slice(0, KWH_PER_PERCENT_SAMPLES);
  if (usable.length < KWH_PER_PERCENT_MIN_SAMPLES) return nominal;
  const weighted = now != null && usable.every((s) => s.endedAt != null);
  const m = weighted
    ? weightedMedian(
        usable.map((s) => ({
          value: s.kwh / s.deltaPercent,
          weight: 0.5 ** (Math.max(0, now.getTime() - s.endedAt!.getTime()) / (SAMPLE_HALF_LIFE_DAYS * 86_400_000)),
        })),
      )
    : median(usable.map((s) => s.kwh / s.deltaPercent))!;
  return Math.min(1.2 * nominal, Math.max(0.8 * nominal, m));
}

/**
 * The reading pair around one charge (D92), from readings the car actually
 * produces. Before: the latest reading up to BEFORE_MAX_MS before the start
 * (or within BEFORE_GRACE_MS after it). After: the first reading up to
 * AFTER_MAX_MS after the end. The car must not have been driven between them
 * (odometer moved ≤ MAX_DRIVEN_KM; without an odometer on both, the before
 * reading must be ≤ NO_ODOMETER_MAX_MS old), and no other charge may overlap
 * the span between them. Null otherwise. `readings` and `others` in any order.
 */
export function chargeReadings(
  readings: CarReadingPoint[],
  charge: { startedAt: Date; endedAt: Date },
  others: { startedAt: Date; endedAt: Date | null }[] = [],
): { before: CarReadingPoint; after: CarReadingPoint } | null {
  const s = charge.startedAt.getTime();
  const e = charge.endedAt.getTime();
  let before: CarReadingPoint | null = null;
  let after: CarReadingPoint | null = null;
  for (const r of readings) {
    const t = r.at.getTime();
    if (t <= s + BEFORE_GRACE_MS && t >= s - BEFORE_MAX_MS && t < e && (!before || t > before.at.getTime())) before = r;
    if (t >= e && t <= e + AFTER_MAX_MS && (!after || t < after.at.getTime())) after = r;
  }
  if (!before || !after) return null;
  if (before.odometerKm != null && after.odometerKm != null) {
    if (Math.abs(after.odometerKm - before.odometerKm) > MAX_DRIVEN_KM) return null;
  } else if (s - before.at.getTime() > NO_ODOMETER_MAX_MS) {
    return null;
  }
  const from = before.at.getTime();
  const to = after.at.getTime();
  const overlapping = others.some((o) => {
    if (o.startedAt.getTime() === s && o.endedAt?.getTime() === e) return false; // the charge itself
    return o.startedAt.getTime() < to && (o.endedAt?.getTime() ?? Infinity) > from;
  });
  return overlapping ? null : { before, after };
}

/** A charge the learner may use (`counts`: this car, energy into its battery) or must avoid overlapping. */
export interface LearnCharge {
  id: string;
  startedAt: Date;
  endedAt: Date | null;
  /** Measured wall kWh; null when unknown. */
  kwh: number | null;
  counts: boolean;
}

export type LearnedSample = KwhPerPercentSample & {
  id: string;
  startedAt: Date;
  endedAt: Date;
  before: CarReadingPoint;
  after: CarReadingPoint;
};

/** The samples behind the learned kWh per % (D92), newest first: one per counting charge with a clean reading pair. */
export function kwhPerPercentSamples(charges: LearnCharge[], readings: CarReadingPoint[]): LearnedSample[] {
  const samples: LearnedSample[] = [];
  for (const charge of charges) {
    if (!charge.counts || charge.endedAt == null || charge.kwh == null || charge.kwh <= 0) continue;
    const others = charges.filter((o) => o.id !== charge.id && (o.kwh == null || o.kwh >= 0.1));
    const pair = chargeReadings(readings, { startedAt: charge.startedAt, endedAt: charge.endedAt }, others);
    if (!pair) continue;
    samples.push({
      id: charge.id,
      kwh: charge.kwh,
      deltaPercent: pair.after.percent - pair.before.percent,
      startedAt: charge.startedAt,
      endedAt: charge.endedAt,
      before: pair.before,
      after: pair.after,
    });
  }
  return samples.sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime());
}

/** A vehicle_telemetry row as stored: a full snapshot, so one signal may be carried forward from an older delivery. */
export interface TelemetryRow {
  percent: number | null;
  batteryReportedAt: Date | null;
  odometerKm: number | null;
  odometerReportedAt: Date | null;
  createdAt: Date;
}

/** The odometer only belongs to a battery reading when both were reported within this of each other. */
export const SAME_DELIVERY_MS = 10 * 60_000;

/**
 * Readings for the learner from stored telemetry (D92 review): one per
 * battery report (rows repeating a carried-forward battery value are
 * dropped, keeping the earliest stored), and the odometer only when it was
 * reported with that battery value -- a carried-forward odometer could pair
 * a pre-drive % with a post-drive km (or the reverse).
 */
export function readingPointsFromTelemetry(rows: TelemetryRow[]): CarReadingPoint[] {
  const byReport = new Map<number, TelemetryRow>();
  for (const row of rows) {
    if (row.percent == null || row.batteryReportedAt == null) continue;
    const key = row.batteryReportedAt.getTime();
    const seen = byReport.get(key);
    if (!seen || row.createdAt.getTime() < seen.createdAt.getTime()) byReport.set(key, row);
  }
  return [...byReport.values()]
    .map((row) => {
      const sameDelivery =
        row.odometerKm != null &&
        row.odometerReportedAt != null &&
        Math.abs(row.odometerReportedAt.getTime() - row.batteryReportedAt!.getTime()) <= SAME_DELIVERY_MS;
      return { percent: row.percent!, at: row.batteryReportedAt!, odometerKm: sameDelivery ? row.odometerKm : null };
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}
