import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { db } from "@/lib/db";
import { chargeSchedules, chargerStateLog, manualChargeSessions, vehicleTelemetry, zaptecSessions } from "@/lib/db/schema";
import { getStateOfCharge, stateOfChargeCarId } from "@/lib/smartcar/client";
import { defaultCarId } from "@/lib/cars";
import type { ChargerState } from "@/lib/zaptec/types";
import { planDeliveredKwh } from "@/lib/records";
import {
  BEFORE_MAX_MS,
  KWH_PER_PERCENT_MIN_SAMPLES,
  MIN_DELTA_PERCENT,
  deliveredAtReading,
  drawnKwhBetween,
  kwhPerPercentSamples,
  aimPercent,
  learnKwhPerPercent,
  readingDecision,
  readingPointsFromTelemetry,
  type BatteryReading,
  type CarReadingPoint,
  type LearnCharge,
  type LearnedSample,
  type ReadingAction,
  type SocAdjust,
} from "./socTarget";

// D86, the DB side: the tick's battery reading, the learned kWh per %, and
// applying a reading to an open plan or automatic session. Nothing here sends
// a charger command -- a "complete" goes back to the caller's completion path.

type Schedule = typeof chargeSchedules.$inferSelect;
type SessionRow = typeof manualChargeSessions.$inferSelect;

/** A battery reading and the car it belongs to (M1: only the household's Smartcar car reports). */
export type CarReading = BatteryReading & { carId: string | null };

/**
 * The car's latest battery reading: the newer of Smartcar's API and the
 * newest webhook row (same rule as Hjem and resolveSocPercent), with its car.
 * Null when the car has never reported.
 */
export async function latestBatteryReading(): Promise<CarReading | null> {
  const [api, [row]] = await Promise.all([
    getStateOfCharge().catch(() => null),
    db
      .select({ percent: vehicleTelemetry.batteryPercent, at: vehicleTelemetry.batteryReportedAt, carId: vehicleTelemetry.carId })
      .from(vehicleTelemetry)
      .where(isNotNull(vehicleTelemetry.batteryPercent))
      .orderBy(desc(vehicleTelemetry.batteryReportedAt))
      .limit(1),
  ]);
  const fromRow = row?.percent != null && row.at ? { percent: row.percent, oemUpdatedAt: row.at } : null;
  if (api && (!fromRow || api.oemUpdatedAt.getTime() >= fromRow.oemUpdatedAt.getTime())) {
    return { ...api, carId: await stateOfChargeCarId().catch(() => null) };
  }
  if (!fromRow) return null;
  // Rows from before car attribution (design 6c) belong to the default car.
  return { ...fromRow, carId: row!.carId ?? (await defaultCarId()) };
}

type KwhPerPercentDetails = { kwhPerPercent: number; learned: boolean; samples: LearnedSample[] };

// M2: completed plans change rarely; one lookup per ~10 min per capacity is plenty (tick and Hjem).
const CACHE_MS = 10 * 60_000;
const kppCache = new Map<number, { at: number; value: KwhPerPercentDetails }>();
/** Tests only. */
export function resetKwhPerPercentCache(): void {
  kppCache.clear();
}

/** The learned kWh per % with the samples behind it (newest first), for Innstillinger → Bil. */
export async function getKwhPerPercentDetails(capacityKwh: number): Promise<KwhPerPercentDetails> {
  const hit = kppCache.get(capacityKwh);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await loadKwhPerPercentDetails(capacityKwh);
  kppCache.set(capacityKwh, { at: Date.now(), value });
  return value;
}

/** How far back the learner looks for charges (D92). */
const LEARN_LOOKBACK_MS = 120 * 86_400_000;
const CANDIDATE_LIMIT = 40;

/**
 * Every charge since `since` that the learner may use or must avoid
 * overlapping, and the default car's readings with their odometer (D92).
 * Wall kWh is measured: Zaptec's own session total when the session belongs
 * to that one charge, else the plan's / session row's recorded energy.
 */
export async function loadLearningData(since: Date): Promise<{ charges: LearnCharge[]; readings: CarReadingPoint[] }> {
  const carId = await defaultCarId();
  const [plans, sessions, zaptec, rows] = await Promise.all([
    db
      .select()
      .from(chargeSchedules)
      .where(
        and(
          inArray(chargeSchedules.status, ["completed", "cancelled"]),
          isNotNull(chargeSchedules.startedAt),
          isNotNull(chargeSchedules.endedAt),
          gte(chargeSchedules.endedAt, since),
        ),
      )
      .orderBy(desc(chargeSchedules.endedAt))
      .limit(CANDIDATE_LIMIT),
    db
      .select()
      .from(manualChargeSessions)
      .where(and(isNotNull(manualChargeSessions.endedAt), gte(manualChargeSessions.endedAt, since)))
      .orderBy(desc(manualChargeSessions.endedAt))
      .limit(CANDIDATE_LIMIT),
    db
      .select({ id: zaptecSessions.id, energyKwh: zaptecSessions.energyKwh })
      .from(zaptecSessions)
      .where(gte(zaptecSessions.endedAt, since)),
    db
      .select({
        percent: vehicleTelemetry.batteryPercent,
        batteryReportedAt: vehicleTelemetry.batteryReportedAt,
        odometerKm: vehicleTelemetry.odometerKm,
        odometerReportedAt: vehicleTelemetry.odometerReportedAt,
        createdAt: vehicleTelemetry.createdAt,
        carId: vehicleTelemetry.carId,
      })
      .from(vehicleTelemetry)
      .where(
        and(
          isNotNull(vehicleTelemetry.batteryPercent),
          isNotNull(vehicleTelemetry.batteryReportedAt),
          gte(vehicleTelemetry.batteryReportedAt, new Date(since.getTime() - BEFORE_MAX_MS)),
        ),
      )
      .orderBy(asc(vehicleTelemetry.batteryReportedAt)),
  ]);
  // A Zaptec session that only one charge row points at holds exactly that charge's energy.
  const sessionUse = new Map<string, number>();
  for (const id of [...plans.map((p) => p.zaptecSessionId), ...sessions.map((s) => s.zaptecSessionId)]) {
    if (id) sessionUse.set(id, (sessionUse.get(id) ?? 0) + 1);
  }
  const zaptecKwh = new Map(zaptec.map((z) => [z.id, Number(z.energyKwh)]));
  const exact = (sessionId: string | null) =>
    sessionId && sessionUse.get(sessionId) === 1 && zaptecKwh.has(sessionId) ? zaptecKwh.get(sessionId)! : null;

  const charges: LearnCharge[] = [
    ...plans.map((p) => ({
      id: p.id,
      startedAt: p.startedAt!,
      endedAt: p.endedAt,
      kwh: exact(p.zaptecSessionId) ?? planDeliveredKwh(p),
      counts: (p.carId ?? carId) === carId,
    })),
    ...sessions.map((s) => ({
      id: s.id,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      kwh: exact(s.zaptecSessionId) ?? (s.energyKwh != null ? Number(s.energyKwh) : null),
      // Forvarm's energy partly heats the cabin, and a guest's goes into another car.
      counts: (s.kind === "manual" || s.kind === "automatic") && (s.carId ?? carId) === carId,
    })),
  ];
  // Rows are full snapshots: drop carried-forward battery repeats and odometers from another delivery.
  const readings: CarReadingPoint[] = readingPointsFromTelemetry(
    rows
      .filter((r) => r.carId == null || r.carId === carId)
      .map((r) => ({ ...r, odometerKm: r.odometerKm != null ? Number(r.odometerKm) : null })),
  );
  return { charges, readings };
}

async function loadKwhPerPercentDetails(capacityKwh: number): Promise<KwhPerPercentDetails> {
  const nominal = capacityKwh / 100;
  try {
    const now = new Date();
    const { charges, readings } = await loadLearningData(new Date(now.getTime() - LEARN_LOOKBACK_MS));
    const samples = kwhPerPercentSamples(charges, readings);
    const kwhPerPercent = learnKwhPerPercent(samples, capacityKwh, now);
    const usable = samples.filter((s) => s.kwh > 0 && s.deltaPercent >= MIN_DELTA_PERCENT).length;
    return { kwhPerPercent, learned: usable >= KWH_PER_PERCENT_MIN_SAMPLES, samples };
  } catch (error) {
    console.warn("[scheduler] kWh per % lookup failed:", error instanceof Error ? error.message : error);
    return { kwhPerPercent: nominal, learned: false, samples: [] };
  }
}

/**
 * kWh from the wall per battery % (D86, D92): learned from charges with a
 * clean reading on each side, else capacity/100. Use it wherever a % becomes kWh.
 */
export async function getKwhPerPercent(capacityKwh: number): Promise<number> {
  return (await getKwhPerPercentDetails(capacityKwh)).kwhPerPercent;
}

/** The "capacity" to plan with: 100 × the learned kWh per %. Drop-in for capacityKwh in % → kWh maths. */
export async function getPlanningCapacityKwh(capacityKwh: number): Promise<number> {
  return Math.round((await getKwhPerPercent(capacityKwh)) * 100 * 100) / 100;
}

/**
 * Plan kWh delivered when the reading was taken, from the measured state log
 * (H1): delivered now minus what the charger logged drawing since then. Null
 * without a log row in force at the reading -- drift is skipped then.
 */
export async function deliveredAtReadingFromLog(
  chargerId: string,
  reading: BatteryReading,
  deliveredKwh: number,
  floor: number,
  now: Date,
): Promise<number | null> {
  const rows = await db
    .select({ observedAt: chargerStateLog.observedAt, operationMode: chargerStateLog.operationMode, powerKw: chargerStateLog.powerKw })
    .from(chargerStateLog)
    .where(
      and(
        eq(chargerStateLog.chargerId, chargerId),
        gte(chargerStateLog.observedAt, new Date(reading.oemUpdatedAt.getTime() - 24 * 3_600_000)),
        lte(chargerStateLog.observedAt, now),
      ),
    )
    .orderBy(asc(chargerStateLog.observedAt));
  const drawn = drawnKwhBetween(
    rows.map((r) => ({ ...r, powerKw: r.powerKw == null ? null : Number(r.powerKw) })),
    reading.oemUpdatedAt,
    now,
  );
  return deliveredAtReading({ deliveredKwh, drawnSinceKwh: drawn, floor });
}

/**
 * Applies the latest reading to an open user plan or Smart row. Returns the
 * decision; a "retarget" (user plans only) is already written to the row
 * (guarded so a closed row is never touched). `deliveredKwh` is the plan's
 * reconciled total. A reading from another car than the plan's is ignored (M1).
 */
export async function checkPlanReading(input: {
  schedule: Schedule;
  state: ChargerState;
  deliveredKwh: number;
  reading: CarReading | null;
  kwhPerPercent: number;
  now: Date;
}): Promise<ReadingAction> {
  const { schedule, now } = input;
  let reading = input.reading;
  if (reading && reading.carId !== (schedule.carId ?? (await defaultCarId()))) reading = null;
  const lastAdjust = (schedule.socAdjust as SocAdjust | null) ?? null;
  const allowRetarget = schedule.source !== "smart";
  const action = readingDecision({
    reading,
    chargingStartedAt: schedule.startedAt,
    targetPercent: schedule.targetPercent,
    startPercent: schedule.startPercent,
    deliveredKwh: input.deliveredKwh,
    deliveredAtReadingKwh:
      reading && allowRetarget && schedule.startedAt
        ? await deliveredAtReadingFromLog(schedule.chargerId, reading, input.deliveredKwh, lastAdjust?.delivered ?? 0, now)
        : null,
    targetKwh: Number(schedule.targetEnergyKwh),
    kwhPerPercent: input.kwhPerPercent,
    lastAdjust,
    allowRetarget,
    now,
  });
  if (action.kind === "retarget") {
    await db
      .update(chargeSchedules)
      .set({ targetEnergyKwh: action.targetKwh.toFixed(2), socAdjust: action.adjust, updatedAt: now })
      .where(and(eq(chargeSchedules.id, schedule.id), inArray(chargeSchedules.status, ["pending", "active"])));
    console.log(`[scheduler] plan ${schedule.id}: battery ${action.adjust.percent} % -> target ${action.targetKwh} kWh`);
  }
  return action;
}

/**
 * The same for an open automatic session ("Lad med en gang", target %
 * = settings.smartTargetPercent). Its starting % is implied by the target
 * kWh it was opened with. A "retarget" is written to the row. Only for a row
 * attributed to the reading's car (M1): a guest's or another car's never.
 */
export async function checkSessionReading(input: {
  row: SessionRow;
  state: ChargerState;
  deliveredKwh: number;
  targetPercent: number;
  reading: CarReading | null;
  kwhPerPercent: number;
  now: Date;
}): Promise<ReadingAction> {
  const { row, now, kwhPerPercent } = input;
  if (row.kind !== "automatic") return { kind: "none", why: "not automatic" };
  const reading = input.reading && row.carId != null && input.reading.carId === row.carId ? input.reading : null;
  const lastAdjust = (row.socAdjust as SocAdjust | null) ?? null;
  const targetKwh = row.targetKwh == null ? null : Number(row.targetKwh);
  const action = readingDecision({
    reading,
    chargingStartedAt: row.startedAt,
    // D92 review: its target kWh aims a point under (automaticTargetKwh), so the
    // baseline and a new target use that aim; a reading still completes at the target.
    targetPercent: input.targetPercent,
    aimPercent: aimPercent(input.targetPercent),
    startPercent:
      targetKwh != null && kwhPerPercent > 0 ? Math.round(aimPercent(input.targetPercent) - targetKwh / kwhPerPercent) : null,
    deliveredKwh: input.deliveredKwh,
    deliveredAtReadingKwh: reading
      ? await deliveredAtReadingFromLog(row.chargerId, reading, input.deliveredKwh, lastAdjust?.delivered ?? 0, now)
      : null,
    targetKwh,
    kwhPerPercent,
    lastAdjust,
    allowRetarget: true,
    now,
  });
  if (action.kind === "retarget") {
    await db
      .update(manualChargeSessions)
      .set({ targetKwh: action.targetKwh.toFixed(2), socAdjust: action.adjust })
      .where(and(eq(manualChargeSessions.id, row.id), isNull(manualChargeSessions.endedAt)));
    console.log(`[scheduler] automatic session ${row.id}: battery ${action.adjust.percent} % -> target ${action.targetKwh} kWh`);
  }
  return action;
}
