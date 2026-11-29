export interface ZaptecTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

export interface ZaptecCharger {
  id: string;
  name: string;
  deviceId: string;
  isOnline: boolean;
  operatingMode: number;
  installationId: string;
  installationName: string;
  circuitId: string;
}

export interface ZaptecStateObservation {
  chargerId: string;
  stateId: number;
  stateName: string | null;
  timestamp: string;
  valueAsString: string | null;
}

// Raw wire shapes: the Zaptec API responds in PascalCase, unlike its
// snake_case OAuth token endpoint. These are mapped into the camelCase
// types above immediately after fetching, in src/lib/zaptec/client.ts.
export interface ZaptecChargerApi {
  Id: string;
  Name: string;
  DeviceId: string;
  IsOnline: boolean;
  OperatingMode: number;
  InstallationId: string;
  InstallationName: string;
  CircuitId: string;
}

export interface ZaptecChargerListApiResponse {
  Pages: number;
  TotalCount: number;
  Data: ZaptecChargerApi[];
}

export interface ZaptecCircuitApiResponse {
  Id: string;
  Name: string;
  MaxCurrent: number;
  InstallationId: string;
  Active: boolean;
}

// Only the one field this app reads -- the real response has many more.
export interface ZaptecInstallationApiResponse {
  IsRequiredAuthentication: boolean;
}

export interface ZaptecStateObservationApi {
  ChargerId: string;
  StateId: number;
  StateName?: string | null;
  Timestamp: string;
  ValueAsString: string | null;
}

export interface ChargeHistoryEntry {
  id: string;
  chargerId: string;
  deviceName: string;
  startedAt: string;
  endedAt: string | null;
  energyKwh: number;
  userFullName: string | null;
}

export interface ZaptecChargeHistoryEntryApi {
  Id: string;
  ChargerId: string;
  DeviceName: string;
  StartDateTime: string;
  EndDateTime: string | null;
  Energy: number;
  UserFullName: string | null;
}

export interface ZaptecChargeHistoryApiResponse {
  Pages: number;
  TotalCount: number;
  Data: ZaptecChargeHistoryEntryApi[];
}

export interface LastCompletedSession {
  startedAt: string;
  endedAt: string;
  energyKwh: number;
  /** D72: the Zaptec session this was (723's SessionId). */
  sessionId?: string | null;
  /** D72: the charger's meter register at the begin, every whole hour and the end (OCMF). */
  meterReadings?: MeterReading[] | null;
}

export interface MeterReading {
  /** ISO time. */
  at: string;
  /** Cumulative meter register, kWh. */
  kwh: number;
}

// Derived, convenience view over the raw observation array for a single charger.
export interface ChargerState {
  chargerId: string;
  isOnline: boolean;
  operationMode: number | null;
  finalStopActive: boolean | null;
  chargeCurrentSetAmps: number | null;
  instantPowerWatts: number | null;
  sessionEnergyKwh: number | null;
  /** D96: when Zaptec last reported sessionEnergyKwh (553's own timestamp, ISO UTC); it lags the real energy. */
  sessionEnergyObservedAt?: string | null;
  observedAt: string | null;
  // GUID of whatever session is current (plugged-in or charging); used to
  // link a schedule to its real Zaptec session once that session appears in
  // getChargeHistory(). Changes whenever a new physical session starts.
  sessionId: string | null;
  // Seconds into the current session; only reported while actively charging.
  chargeDurationSeconds: number | null;
  // When Smart Eco Mode (or another schedule) has decided to start charging;
  // null when no schedule is configured or the format wasn't parseable.
  scheduledChargingStartAt: string | null;
  // The last session the charger finished, independent of any session in
  // progress right now — only updates when a session ends.
  lastCompletedSession: LastCompletedSession | null;
  // The real maximum this charger can deliver right now: min(charger's own
  // current limit, its circuit's current limit) x active phases x 230V.
  // Null only if either reading is unavailable.
  maxPowerKw: number | null;
  // Whether the installation's "Require authentication" is on. When true,
  // this app can only control an already-authorized session (pause/resume);
  // it has no way to authorize a brand-new one -- see appHasControl() in
  // state.ts. Null if the lookup failed.
  installationRequiresAuth: boolean | null;
  // D69: CurrentPhase1-3 (observations 507-509) in amps, one per phase
  // (null where not reported); null when none are. Shows a car that stopped
  // drawing even while the operation mode still says "charging".
  phaseCurrentsAmps?: (number | null)[] | null;
  // D69: every observation as Zaptec reported it (stateId -> ValueAsString),
  // kept in charger_state_log when something changes.
  rawObservations?: Record<string, string | null> | null;
  // D73: Warnings (804, bitmask), Notifications (803), signal (809, dBm).
  health?: { warnings: number | null; notifications: number | null; signalDbm: number | null } | null;
}
