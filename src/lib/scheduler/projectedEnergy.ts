import type { ChargerState } from "@/lib/zaptec/types";
import { isDrawing } from "./chargingSince";

// D96: Zaptec's session energy (observation 553) lags. In production it
// moves in steps several minutes apart (it read 0.000 a minute into the
// 26 Nov charge, and plans have finished 0.15-0.55 kWh over target, about
// 2-7 min at 4.4 kW). For the completion check only, the energy the car
// drew since 553 was last reported is added: measured power (513) × the time
// since 553's own timestamp, while the car is drawing. Never stored, never
// used for re-plans, learning or history -- those stay measured. Pure.

/** The projection covers at most this long since 553's timestamp… */
export const PROJECTION_MAX_MS = 15 * 60_000;
/** …and never adds more than this. */
export const PROJECTION_MAX_KWH = 1;

/** Zaptec's observation timestamps are UTC without a zone ("2026-11-26T16:48:55.387"). */
export function parseZaptecTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = /(Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * kWh the car has drawn since 553 was reported (0 when it isn't drawing,
 * when 553 has no timestamp, or when there's no power reading), capped at
 * PROJECTION_MAX_MS of power and PROJECTION_MAX_KWH.
 */
export function unreportedKwh(
  state: Pick<ChargerState, "operationMode" | "instantPowerWatts"> &
    Partial<Pick<ChargerState, "sessionEnergyObservedAt" | "chargeDurationSeconds">>,
  now: Date,
): number {
  const kw = state.instantPowerWatts != null ? state.instantPowerWatts / 1000 : null;
  if (kw == null || !isDrawing({ operationMode: state.operationMode, powerKw: kw })) return 0;
  const reportedAt = parseZaptecTimestamp(state.sessionEnergyObservedAt);
  if (!reportedAt) return 0;
  // Only time the car has been drawing since the last (re)start counts: 553
  // isn't re-reported while paused, so its age alone would count the pause
  // (review of D96). chargeDurationSeconds is that drawing stretch (D84);
  // unknown means no projection.
  const drawingMs = state.chargeDurationSeconds != null ? Math.max(0, state.chargeDurationSeconds * 1000) : 0;
  const ms = Math.min(PROJECTION_MAX_MS, drawingMs, Math.max(0, now.getTime() - reportedAt.getTime()));
  return Math.min(PROJECTION_MAX_KWH, kw * (ms / 3_600_000));
}

/** Whether the measured kWh plus what the meter hasn't reported yet reaches the target (the completion check only). */
export function reachedWithLag(input: {
  deliveredKwh: number;
  targetKwh: number | null;
  state: Parameters<typeof unreportedKwh>[0];
  now: Date;
}): boolean {
  if (input.targetKwh == null) return false;
  return input.deliveredKwh + unreportedKwh(input.state, input.now) >= input.targetKwh;
}
