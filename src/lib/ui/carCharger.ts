import type { ChargerState } from "@/lib/zaptec/types";
import { ObservationId } from "@/lib/zaptec/constants";

// Innstillinger → Bil og lader (HANDOFF §6g): the pure parts of the two
// detail pages. Unit tested in carCharger.test.ts.

/** Which step of the power fallback chain a plan's estimate uses right now. */
export type PowerSource = "observed" | "learned" | "circuit" | "default";

export const POWER_CHAIN: readonly PowerSource[] = ["observed", "learned", "circuit", "default"];

/**
 * The step in use, in the order estimateChargingPlan() (src/lib/scheduler/engine.ts)
 * picks its power: the live reading while charging, the learned rate, the
 * circuit's max, then DEFAULT_ASSUMED_POWER_KW.
 */
export function activePowerSource(
  state: Pick<ChargerState, "instantPowerWatts" | "maxPowerKw"> | null,
  learnedPowerKw: number | null,
): PowerSource {
  if (state?.instantPowerWatts && state.instantPowerWatts > 0) return "observed";
  if (learnedPowerKw != null) return "learned";
  if (state?.maxPowerKw != null) return "circuit";
  return "default";
}

const NOMINAL_VOLTAGE = 230;

/** Phases from MaxPhases (520, a bitmask) and the amps behind maxPowerKw; null when unknown. */
export function circuitLimit(
  state: Pick<ChargerState, "maxPowerKw" | "rawObservations"> | null,
): { amps: number; phases: number } | null {
  const raw = state?.rawObservations?.[String(ObservationId.MaxPhases)];
  const mask = raw != null ? Number(raw) : NaN;
  if (!Number.isFinite(mask) || mask <= 0 || state?.maxPowerKw == null) return null;
  let phases = 0;
  for (let bit = mask; bit > 0; bit >>= 1) phases += bit & 1;
  if (phases === 0) return null;
  return { amps: Math.round((state.maxPowerKw * 1000) / (phases * NOMINAL_VOLTAGE)), phases };
}

export interface PowerSpread {
  min: number;
  max: number;
  median: number;
}

/** Min, max and median of the learned-power samples, for the dot plot; null with none. */
export function powerSpread(values: number[]): PowerSpread | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { min: sorted[0], max: sorted[sorted.length - 1], median };
}

export interface PlugEvent {
  type: "plugged_in" | "unplugged";
  at: Date;
}

export interface CarConnection {
  connected: boolean;
  /** When the car was plugged in (connected) or last plugged in (not), if known. */
  pluggedInAt: Date | null;
  /** The last unplug, when not connected. */
  unpluggedAt: Date | null;
}

/**
 * Connected or not, from the charger's own plug-in/unplug activity lines
 * (the tick logs them, so this needs no Zaptec call). Events in any order.
 */
export function carConnection(events: PlugEvent[]): CarConnection {
  const sorted = [...events].sort((a, b) => b.at.getTime() - a.at.getTime());
  const latest = sorted[0];
  if (!latest) return { connected: false, pluggedInAt: null, unpluggedAt: null };
  if (latest.type === "plugged_in") return { connected: true, pluggedInAt: latest.at, unpluggedAt: null };
  const before = sorted.find((e) => e.type === "plugged_in" && e.at.getTime() <= latest.at.getTime());
  return { connected: false, pluggedInAt: before?.at ?? null, unpluggedAt: latest.at };
}

// --- Innstillinger → Bil: Lading and Kjøring (D94) ---------------------------

/** An odometer reading from vehicle_telemetry. */
export interface OdometerPoint {
  at: Date;
  odometerKm: number | null;
}

/** The last odometer value at or before `t`; null without one. */
export function odometerAt(readings: OdometerPoint[], t: Date): number | null {
  let best: OdometerPoint | null = null;
  for (const r of readings) {
    if (r.odometerKm == null || r.at.getTime() > t.getTime()) continue;
    if (!best || r.at.getTime() > best.at.getTime()) best = r;
  }
  return best?.odometerKm ?? null;
}

/**
 * Km driven in [from, to): the last odometer reading before `to` minus the
 * last one before `from` (or the first one inside the span without one).
 * Null when the span has no reading at all.
 */
export function kmBetween(readings: OdometerPoint[], from: Date, to: Date): number | null {
  const inside = readings
    .filter((r) => r.odometerKm != null && r.at.getTime() >= from.getTime() && r.at.getTime() < to.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  if (inside.length === 0) return null;
  const start = odometerAt(readings.filter((r) => r.at.getTime() < from.getTime()), from) ?? inside[0].odometerKm!;
  return Math.max(0, inside[inside.length - 1].odometerKm! - start);
}

/** ISO week number of a "YYYY-MM-DD" Monday key. */
export function isoWeek(mondayKey: string): number {
  const [y, m, d] = mondayKey.split("-").map(Number);
  const thursday = new Date(Date.UTC(y, m - 1, d + 3));
  const jan1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  return Math.floor((thursday.getTime() - jan1.getTime()) / (7 * 86_400_000)) + 1;
}

export interface WeekKm {
  /** Monday of the week (Oslo calendar), "YYYY-MM-DD". */
  weekStart: string;
  week: number;
  km: number | null;
  current: boolean;
}

/**
 * Km per week for the last `weeks` weeks, oldest first, the current week
 * last. `weekStarts` are the Monday 00:00 instants (Oslo), oldest first, and
 * `keys` their "YYYY-MM-DD" names; the caller derives both from the clock.
 */
export function weeklyKm(readings: OdometerPoint[], weekStarts: { key: string; at: Date }[], now: Date): WeekKm[] {
  return weekStarts.map((w, i) => {
    const end = weekStarts[i + 1]?.at ?? now;
    return { weekStart: w.key, week: isoWeek(w.key), km: kmBetween(readings, w.at, end), current: i === weekStarts.length - 1 };
  });
}

/** A home charge of this car with measured energy. */
export interface HomeCharge {
  startedAt: Date;
  endedAt: Date;
  kwh: number;
}

/** Below this many km the consumption isn't shown (one short trip says little). */
export const MIN_CONSUMPTION_KM = 50;
/** A charge with less driving than this since the previous one (back-to-back charges) refills nothing driven. */
export const MIN_PAIR_KM = 1;

/**
 * kWh per 100 km from home charging: each charge refills what was driven
 * since the previous one, so the sum of the charges' kWh (all but the
 * first) over the km between the end of the first and the start of the
 * last. Charges under MIN_PAIR_KM after the previous one (a top-up right
 * after a charge) are left out. Null under MIN_CONSUMPTION_KM or without two charges with an
 * odometer on both sides. Wall kWh, so it includes charging losses.
 */
export function kwhPer100Km(charges: HomeCharge[], readings: OdometerPoint[]): { value: number; km: number; kwh: number } | null {
  const sorted = [...charges].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  let km = 0;
  let kwh = 0;
  for (let i = 1; i < sorted.length; i++) {
    const from = odometerAt(readings, sorted[i - 1].endedAt);
    const to = odometerAt(readings, sorted[i].startedAt);
    if (from == null || to == null || to - from < MIN_PAIR_KM) continue;
    km += to - from;
    kwh += sorted[i].kwh;
  }
  if (km < MIN_CONSUMPTION_KM || kwh <= 0) return null;
  return { value: (kwh / km) * 100, km, kwh };
}

// --- Innstillinger → Bil: the car's own readings as plots (D97) --------------

/** A vehicle_telemetry row as stored (a full snapshot: one signal may be carried forward). */
export interface TelemetrySnapshot {
  batteryPercent: number | null;
  batteryReportedAt: Date | null;
  odometerKm: number | null;
  odometerReportedAt: Date | null;
  createdAt: Date;
}

export interface SeriesPoint {
  at: Date;
  value: number;
}

/** One point per distinct report time (the earliest stored row wins), oldest first -- carried-forward repeats drop out (D95). */
function series(rows: TelemetrySnapshot[], pick: (r: TelemetrySnapshot) => { at: Date | null; value: number | null }): SeriesPoint[] {
  const byAt = new Map<number, { point: SeriesPoint; createdAt: number }>();
  for (const row of rows) {
    const { at, value } = pick(row);
    if (at == null || value == null) continue;
    const seen = byAt.get(at.getTime());
    if (!seen || row.createdAt.getTime() < seen.createdAt) byAt.set(at.getTime(), { point: { at, value }, createdAt: row.createdAt.getTime() });
  }
  return [...byAt.values()].map((v) => v.point).sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Battery readings at their OEM time, de-duplicated by battery_reported_at. */
export function batterySeries(rows: TelemetrySnapshot[]): SeriesPoint[] {
  return series(rows, (r) => ({ at: r.batteryReportedAt, value: r.batteryPercent }));
}

/** Odometer readings at their OEM time, de-duplicated by odometer_reported_at. */
export function odometerSeries(rows: TelemetrySnapshot[]): SeriesPoint[] {
  return series(rows, (r) => ({ at: r.odometerReportedAt, value: r.odometerKm }));
}

/** The plot ranges on the Bil page; 30 is the default. */
export const PLOT_DAYS = [7, 30, 90] as const;
export type PlotDays = (typeof PLOT_DAYS)[number];
export function plotDays(param: unknown): PlotDays {
  const n = Number(param);
  return (PLOT_DAYS as readonly number[]).includes(n) ? (n as PlotDays) : 30;
}

/**
 * X-axis ticks for a plot from `from` to `to`, at most ~5: every day for 7
 * days, every week for 30, every month-ish (30 days) for 90; always ending
 * at `to` (today). Instants, oldest first.
 */
export function axisTicks(from: Date, to: Date, days: number): Date[] {
  const stepDays = days <= 7 ? 1 : days <= 30 ? 7 : 30;
  const ticks: Date[] = [];
  for (let t = to.getTime(); t >= from.getTime() - 1; t -= stepDays * 86_400_000) ticks.unshift(new Date(t));
  return ticks;
}
