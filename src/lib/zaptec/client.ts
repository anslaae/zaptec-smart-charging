import "server-only";
import { getZaptecAccessToken } from "./auth";
import { MOCK_MODE, assertNotMocked } from "@/lib/mock/mode";
import {
  mockListChargers,
  mockGetChargerState,
  mockGetInstallationRequiresAuth,
  mockGetCircuitMaxCurrentAmps,
  mockGetChargeHistory,
  mockSendChargerCommand,
} from "@/lib/mock/zaptec";
import { ZAPTEC_API_BASE, ObservationId, NOMINAL_VOLTAGE, ZaptecCommand } from "./constants";
import type {
  ZaptecChargerListApiResponse,
  ZaptecStateObservation,
  ZaptecStateObservationApi,
  ChargerState,
  ZaptecCharger,
  ChargeHistoryEntry,
  ZaptecChargeHistoryApiResponse,
  ZaptecCircuitApiResponse,
  ZaptecInstallationApiResponse,
} from "./types";
import { parseCompletedSession } from "./ocmf";
import { fillChargeDuration } from "@/lib/scheduler/chargingSince.server";
import { parseZaptecTimestamp } from "@/lib/scheduler/projectedEnergy";

export { isCurrentlyCharging, isPausedAndResumable } from "./state";

async function zaptecFetch(
  path: string,
  init?: RequestInit & { next?: { revalidate?: number } },
): Promise<Response> {
  assertNotMocked("Zaptec API");
  const token = await getZaptecAccessToken();
  const response = await fetch(`${ZAPTEC_API_BASE}${path}`, {
    // Zaptec's fair-use policy asks integrators not to poll aggressively;
    // callers that pass `next.revalidate` opt into Next.js's fetch cache
    // instead of always hitting the API fresh.
    cache: init?.next ? undefined : "no-store",
    ...init,
    headers: {
      ...init?.headers,
      Authorization: `Bearer ${token}`,
    },
  });
  return response;
}

export async function listChargers(): Promise<ZaptecCharger[]> {
  if (MOCK_MODE) return mockListChargers();
  // The charger list rarely changes; Zaptec's fair-use policy explicitly
  // asks for this to be fetched at most once an hour rather than on every
  // poll.
  const response = await zaptecFetch("/api/chargers?PageSize=100", {
    next: { revalidate: 3600 },
  });
  if (!response.ok) {
    throw new Error(`Failed to list chargers: ${response.status}`);
  }
  const data = (await response.json()) as ZaptecChargerListApiResponse;
  return data.Data.map((charger) => ({
    id: charger.Id,
    name: charger.Name,
    deviceId: charger.DeviceId,
    isOnline: charger.IsOnline,
    operatingMode: charger.OperatingMode,
    installationId: charger.InstallationId,
    installationName: charger.InstallationName,
    circuitId: charger.CircuitId,
  }));
}

// A circuit's current limit is an electrical installation fact that
// essentially never changes, so this is cached hard (24h) — fetching it on
// every poll would be exactly the "aggressive polling" Zaptec's fair-use
// policy asks integrators to avoid.
export async function getCircuitMaxCurrentAmps(circuitId: string): Promise<number | null> {
  if (MOCK_MODE) return mockGetCircuitMaxCurrentAmps();
  const response = await zaptecFetch(`/api/circuits/${circuitId}`, {
    next: { revalidate: 86_400 },
  });
  if (!response.ok) return null;
  const data = (await response.json()) as ZaptecCircuitApiResponse;
  return data.MaxCurrent ?? null;
}

// "Require authentication" is a security setting, not something that flips
// minute to minute, but it directly gates whether this app can control the
// charger at all (see appHasControl() in state.ts) -- cached moderately (5
// min) rather than hard like the circuit lookup, so a change shows up fairly
// promptly without polling it on every tick.
export async function getInstallationRequiresAuth(installationId: string): Promise<boolean | null> {
  if (MOCK_MODE) return mockGetInstallationRequiresAuth();
  const response = await zaptecFetch(`/api/installation/${installationId}`, {
    next: { revalidate: 300 },
  });
  if (!response.ok) return null;
  const data = (await response.json()) as ZaptecInstallationApiResponse;
  return data.IsRequiredAuthentication ?? null;
}

// Only the most recent 100 sessions per charger; fine for a household charger,
// but would need real pagination to show a multi-year history.
export async function getChargeHistory(chargerId: string): Promise<ChargeHistoryEntry[]> {
  if (MOCK_MODE) return mockGetChargeHistory(chargerId);
  const response = await zaptecFetch(`/api/chargehistory?ChargerId=${chargerId}&PageSize=100`);
  if (!response.ok) {
    throw new Error(`Failed to read charge history: ${response.status}`);
  }
  const data = (await response.json()) as ZaptecChargeHistoryApiResponse;
  return data.Data.map((entry) => ({
    id: entry.Id,
    chargerId: entry.ChargerId,
    deviceName: entry.DeviceName,
    startedAt: entry.StartDateTime,
    endedAt: entry.EndDateTime,
    energyKwh: entry.Energy,
    userFullName: entry.UserFullName,
  }));
}

function findObservation(
  observations: ZaptecStateObservation[],
  stateId: number,
): ZaptecStateObservation | undefined {
  return observations.find((observation) => observation.stateId === stateId);
}

const numberOf = (raw: string | null | undefined): number | null => {
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

// NextScheduleEvent's exact format (e.g. for Smart Eco Mode) isn't
// documented publicly; parsed defensively as an ISO-ish date string and
// simply omitted if it doesn't parse cleanly.
function parseScheduledStart(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// MaxPhases is a bitmask (Phase_1=1, Phase_2=2, Phase_3=4, All=7); the
// number of set bits is how many phases are actually available.
function countPhases(bitmask: number): number {
  return [1, 2, 4].filter((bit) => (bitmask & bit) !== 0).length;
}

export async function getChargerState(
  chargerId: string,
  isOnline: boolean,
  circuitId: string,
  installationId: string,
): Promise<ChargerState> {
  if (MOCK_MODE) return fillChargeDuration(mockGetChargerState(chargerId), new Date());
  // Independent requests -- fetched together rather than one after the
  // other. The circuit and installation lookups are both cached, so this
  // only matters on a cache miss, but it's free to do regardless.
  const [response, circuitMaxCurrentAmps, installationRequiresAuth] = await Promise.all([
    zaptecFetch(`/api/chargers/${chargerId}/state`),
    getCircuitMaxCurrentAmps(circuitId),
    getInstallationRequiresAuth(installationId),
  ]);
  if (!response.ok) {
    throw new Error(`Failed to read charger state: ${response.status}`);
  }
  const rawObservations = (await response.json()) as ZaptecStateObservationApi[];
  const observations: ZaptecStateObservation[] = rawObservations.map((raw) => ({
    chargerId: raw.ChargerId,
    stateId: raw.StateId,
    stateName: raw.StateName ?? null,
    timestamp: raw.Timestamp,
    valueAsString: raw.ValueAsString,
  }));

  const operationModeObs = findObservation(
    observations,
    ObservationId.ChargerOperationMode,
  );
  const finalStopActiveObs = findObservation(
    observations,
    ObservationId.FinalStopActive,
  );
  const currentSetObs = findObservation(observations, ObservationId.ChargeCurrentSet);
  const powerObs = findObservation(observations, ObservationId.TotalChargePower);
  const sessionEnergyObs = findObservation(
    observations,
    ObservationId.TotalChargePowerSession,
  );
  const chargeDurationObs = findObservation(observations, ObservationId.ChargeDuration);
  const nextScheduleObs = findObservation(observations, ObservationId.NextScheduleEvent);
  const completedSessionObs = findObservation(observations, ObservationId.CompletedSession);
  const chargerMaxCurrentObs = findObservation(observations, ObservationId.ChargerMaxCurrent);
  const maxPhasesObs = findObservation(observations, ObservationId.MaxPhases);
  const sessionIdObs = findObservation(observations, ObservationId.SessionIdentifier);
  const phaseCurrents = [ObservationId.CurrentPhase1, ObservationId.CurrentPhase2, ObservationId.CurrentPhase3].map(
    (id) => {
      const value = Number(findObservation(observations, id)?.valueAsString ?? NaN);
      return Number.isFinite(value) ? value : null;
    },
  );

  const chargerMaxCurrentAmps = chargerMaxCurrentObs?.valueAsString
    ? Number(chargerMaxCurrentObs.valueAsString)
    : null;
  const phases = maxPhasesObs?.valueAsString ? countPhases(Number(maxPhasesObs.valueAsString)) : null;
  const effectiveMaxCurrentAmps =
    chargerMaxCurrentAmps != null && circuitMaxCurrentAmps != null
      ? Math.min(chargerMaxCurrentAmps, circuitMaxCurrentAmps)
      : (chargerMaxCurrentAmps ?? circuitMaxCurrentAmps);
  const maxPowerKw =
    effectiveMaxCurrentAmps != null && phases != null
      ? (effectiveMaxCurrentAmps * phases * NOMINAL_VOLTAGE) / 1000
      : null;

  // D84: this charger never reports ChargeDuration (701); fillChargeDuration
  // derives it from the state log while charging, for every caller at once.
  return fillChargeDuration({
    chargerId,
    isOnline,
    operationMode: operationModeObs?.valueAsString
      ? Number(operationModeObs.valueAsString)
      : null,
    finalStopActive: finalStopActiveObs?.valueAsString
      ? finalStopActiveObs.valueAsString === "1"
      : null,
    chargeCurrentSetAmps: currentSetObs?.valueAsString
      ? Number(currentSetObs.valueAsString)
      : null,
    instantPowerWatts: powerObs?.valueAsString ? Number(powerObs.valueAsString) : null,
    sessionEnergyKwh: sessionEnergyObs?.valueAsString
      ? Number(sessionEnergyObs.valueAsString)
      : null,
    // D96: 553 has its own (lagging) timestamp; the completion check needs it.
    sessionEnergyObservedAt: parseZaptecTimestamp(sessionEnergyObs?.timestamp)?.toISOString() ?? null,
    observedAt:
      operationModeObs?.timestamp ?? powerObs?.timestamp ?? sessionEnergyObs?.timestamp ?? null,
    sessionId: sessionIdObs?.valueAsString ?? null,
    chargeDurationSeconds: chargeDurationObs?.valueAsString
      ? Number(chargeDurationObs.valueAsString)
      : null,
    scheduledChargingStartAt: parseScheduledStart(nextScheduleObs?.valueAsString),
    lastCompletedSession: parseCompletedSession(completedSessionObs?.valueAsString),
    maxPowerKw,
    installationRequiresAuth,
    phaseCurrentsAmps: phaseCurrents.some((a) => a != null) ? phaseCurrents : null,
    health: {
      warnings: numberOf(findObservation(observations, ObservationId.Warnings)?.valueAsString),
      notifications: numberOf(findObservation(observations, ObservationId.Notifications)?.valueAsString),
      signalDbm: numberOf(findObservation(observations, ObservationId.CommunicationSignalStrength)?.valueAsString),
    },
    rawObservations: Object.fromEntries(observations.map((o) => [String(o.stateId), o.valueAsString ?? null])),
  }, new Date());
}

export async function sendChargerCommand(
  chargerId: string,
  commandId: number,
): Promise<void> {
  if (MOCK_MODE) return mockSendChargerCommand(chargerId, commandId);
  const response = await zaptecFetch(
    `/api/chargers/${chargerId}/sendCommand/${commandId}`,
    { method: "POST" },
  );
  if (response.ok) return;

  const bodyText = await response.text();
  // ResumeCharging only undoes a previous StopChargingFinal. Error 528
  // (DeviceCommandRejected) "Charging is not Paused nor Scheduled" just
  // means there was nothing to resume -- i.e. the charger was never
  // stopped by us -- which isn't actually a failure. evcc's production
  // Zaptec driver treats this identically; there is no separate "start a
  // fresh session" command (StartCharging/501 returns 519 UnknownCommand).
  if (commandId === ZaptecCommand.ResumeCharging) {
    try {
      const body = JSON.parse(bodyText) as { Code?: number };
      if (body.Code === 528) return;
    } catch {
      // not JSON -- fall through to throw below
    }
  }

  throw new Error(
    `Zaptec command ${commandId} failed for charger ${chargerId}: ${response.status} ${bodyText}`,
  );
}
