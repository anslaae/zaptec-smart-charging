import Link from "next/link";
import { verifySession } from "@/lib/auth/dal";
import { getDefaultCar } from "@/lib/places";
import { getSettings, pricesOf } from "@/lib/settings";
import { loadDriveReadings, loadSessionRecords } from "@/lib/records";
import { monthInsights, monthKeyOf } from "@/lib/ui/insights";
import { sinceUnplug } from "@/lib/ui/sinceUnplug";
import { PLOT_DAYS, axisTicks, batterySeries, odometerSeries, plotDays, type SeriesPoint } from "@/lib/ui/carCharger";
import {
  loadBatteryReading,
  loadCarConnection,
  loadLastSmartcarWebhook,
  loadTelemetrySnapshots,
} from "@/lib/ui/carCharger.server";
import { getLearnedPowerDetails } from "@/lib/scheduler/powerHistory.server";
import { getKwhPerPercentDetails } from "@/lib/scheduler/socTarget.server";
import { KWH_PER_PERCENT_SAMPLES, MIN_DELTA_PERCENT } from "@/lib/scheduler/socTarget";
import { MiniRing } from "@/components/BatteryRing";
import { DetailHeader, DetailRow, DetailSection } from "@/components/SettingsDetail";
import { TimePlot } from "@/components/TimePlot";
import {
  HOUSEHOLD_TIME_ZONE,
  formatDuration,
  formatKw,
  formatNumber,
  formatPastDayAndTime,
  formatPercent,
} from "@/lib/datetime";
import { fill, nb } from "@/lib/i18n/nb";

const t = nb.settings.car;
const DAY = 86_400_000;
// "Siste lading" looks this far back; older than that shows "–".
const LAST_CHARGE_DAYS = 120;
const RECENT_CHARGES = 5;
// "Kjørt siden lading" needs readings back to the last unplug.
const DRIVEN_READINGS_DAYS = 30;

const weekdayShort = new Intl.DateTimeFormat("nb-NO", { weekday: "short", timeZone: HOUSEHOLD_TIME_ZONE });
const dayMonth = new Intl.DateTimeFormat("nb-NO", { day: "numeric", month: "short", timeZone: HOUSEHOLD_TIME_ZONE });

/** X-axis labels (D97): the last tick is "i dag"; before it weekday names over 7 days, "21. nov." over 30/90. */
function xTicks(from: Date, to: Date, days: number) {
  const ticks = axisTicks(from, to, days);
  return ticks.map((at, i) => ({
    at,
    label: i === ticks.length - 1 ? t.today : days <= 7 ? weekdayShort.format(at) : dayMonth.format(at),
  }));
}

function inWindow(points: SeriesPoint[], from: Date): SeriesPoint[] {
  return points.filter((p) => p.at.getTime() >= from.getTime());
}

// Innstillinger → Bil (HANDOFF §6g): what the app knows about the car, from
// data it already has -- Smartcar's reading and vehicle_telemetry (from the
// car), the plug-in/unplug log and the session records (from the charger).
// No Zaptec call. D94 added Lading (what the plans have learned, the last
// charges); D97 shows the car's battery and odometer readings as plots --
// raw data only; the derived driving figures live in Innsikt.
export default async function CarPage({ searchParams }: PageProps<"/settings/car">) {
  await verifySession();
  const now = new Date();
  const days = plotDays((await searchParams).days);
  const from = new Date(now.getTime() - days * DAY);
  const [car, settings, connection, battery, lastWebhook, power] = await Promise.all([
    getDefaultCar(null),
    getSettings(),
    loadCarConnection(),
    loadBatteryReading(),
    loadLastSmartcarWebhook(),
    getLearnedPowerDetails(),
  ]);
  const capacityKwh = car?.batteryCapacityKwh ?? 46;
  const [readings, { records }, kpp, snapshots] = await Promise.all([
    loadDriveReadings(car?.id ?? null, new Date(now.getTime() - DRIVEN_READINGS_DAYS * DAY)),
    loadSessionRecords(new Date(now.getTime() - LAST_CHARGE_DAYS * DAY), capacityKwh, pricesOf(settings), car?.id ?? null),
    getKwhPerPercentDetails(capacityKwh),
    // A day of slack: a row is stored a little after the car measured it.
    loadTelemetrySnapshots(car?.id ?? null, new Date(from.getTime() - DAY)),
  ]);

  const reading = battery.reading;
  const percent = reading?.percent ?? null;
  const driven = sinceUnplug({ readings, lastUnplug: connection.unpluggedAt, now })?.drivenKm ?? null;
  // The newest of the API answer and the webhook (HANDOFF §6g).
  const smartcarUpdated = [battery.api?.oemUpdatedAt, lastWebhook].filter((d): d is Date => d != null).sort((a, b) => b.getTime() - a.getTime())[0];

  const carCharges = records
    .filter((r) => r.tag !== "guest" && (r.kwh ?? 0) > 0 && (car == null || r.carId === car.id))
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  const lastCharge = carCharges[0];
  const month = monthKeyOf(now);
  const m = monthInsights(records, month, now);
  const monthCount = records.filter((r) => (r.kwh ?? 0) > 0 && monthKeyOf(r.startedAt) === month).length;

  // Lading: the rates the plans use, and the last charges with the car's own readings around them.
  const kppCount = Math.min(KWH_PER_PERCENT_SAMPLES, kpp.samples.filter((s) => s.kwh > 0 && s.deltaPercent >= MIN_DELTA_PERCENT).length);
  const powerCount = power.samples.length;
  const learnedFrom = (count: number) => (count === 1 ? t.learnedFromOne : fill(t.learnedFrom, { count }));
  const sampleById = new Map(kpp.samples.map((s) => [s.id, s]));
  const recent = carCharges.slice(0, RECENT_CHARGES);

  // D97: the car's own readings, one point per report (carried-forward repeats dropped).
  const batteryPoints = inWindow(batterySeries(snapshots), from);
  const odometerPoints = inWindow(odometerSeries(snapshots), from);
  const shade = carCharges
    .filter((r) => r.endedAt != null && r.endedAt.getTime() >= from.getTime())
    .map((r) => ({ from: r.startedAt, to: r.endedAt! }));
  const ticks = xTicks(from, now, days);
  const lastBattery = batteryPoints.at(-1);
  const lastOdometer = odometerPoints.at(-1);
  const batteryValues = batteryPoints.map((p) => p.value);
  const odoLo = odometerPoints.length ? Math.floor(odometerPoints[0].value / 10) * 10 : 0;
  const odoHiRaw = lastOdometer ? Math.ceil(lastOdometer.value / 10) * 10 : 10;
  const odoHi = odoHiRaw > odoLo ? odoHiRaw : odoLo + 10;

  const header = [
    percent != null && reading ? fill(t.measured, { when: formatPastDayAndTime(reading.oemUpdatedAt, now) }) : null,
    percent != null ? fill(t.kwhLeft, { kwh: formatNumber((percent / 100) * capacityKwh, 0) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-6 px-4 pt-6 pb-4">
      <DetailHeader title={car?.name ?? nb.settings.carAndCharger.section} />

      <section className="flex items-center gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-4" data-testid="car-header">
        <MiniRing
          percent={percent}
          size={76}
          unplugged={!connection.connected}
          label={percent != null ? formatPercent(percent) : nb.home.noCar.statusNoBattery}
        />
        <div className="min-w-0">
          <p className="text-[17px] font-semibold">{connection.connected ? t.connectedNow : nb.home.noCar.status}</p>
          {header && <p className="text-sm text-muted">{header}</p>}
          <p className="mt-1 text-xs text-muted">
            {car?.name ?? ""} · {fill(t.capacity, { kwh: formatNumber(capacityKwh, 0) })}
          </p>
        </div>
      </section>

      <DetailSection title={t.fromCar}>
        <DetailRow label={t.drivenSinceCharge} value={driven != null ? fill(t.drivenValue, { km: formatNumber(driven, 0) }) : t.none} />
        <DetailRow
          label={t.smartcar}
          dot={battery.api ? "ok" : "off"}
          value={battery.api ? t.smartcarConnected : t.smartcarDisconnected}
          sub={smartcarUpdated ? fill(t.updated, { when: formatPastDayAndTime(smartcarUpdated, now) }) : null}
        />
      </DetailSection>

      <section className="flex flex-col gap-2" aria-labelledby="car-readings" data-testid="car-readings">
        <div className="flex items-center justify-between gap-3 px-1">
          <h2 id="car-readings" className="text-[13px] font-semibold uppercase tracking-[0.04em] text-muted">
            {t.readings}
          </h2>
          <nav aria-label={t.range} className="flex gap-1">
            {PLOT_DAYS.map((d) => (
              <Link
                key={d}
                href={d === 30 ? "/settings/car" : `/settings/car?days=${d}`}
                replace
                scroll={false}
                aria-label={fill(t.rangeOptionLabel, { days: d })}
                aria-current={d === days ? "true" : undefined}
                className={`flex min-h-8 min-w-11 items-center justify-center rounded-[var(--radius-chip)] px-2 text-xs font-semibold tabular-nums ${
                  d === days ? "bg-accent text-on-accent" : "border border-border bg-surface text-muted"
                }`}
              >
                {fill(t.rangeOption, { days: d })}
              </Link>
            ))}
          </nav>
        </div>
        <div className="rounded-[var(--radius-card)] border border-border bg-surface p-4" data-testid="battery-card">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-[15px]">{t.battery}</h3>
            {lastBattery && (
              <p className="text-right text-sm font-semibold tabular-nums">
                {fill(t.latestBattery, { percent: formatPercent(lastBattery.value), when: formatPastDayAndTime(lastBattery.at, now) })}
              </p>
            )}
          </div>
          {lastBattery ? (
            <>
              <TimePlot
                testId="battery-plot"
                points={batteryPoints}
                from={from}
                to={now}
                yMin={0}
                yMax={100}
                yTicks={[0, 50, 100].map((v) => ({ value: v, label: formatPercent(v) }))}
                xTicks={ticks}
                shade={shade}
                label={fill(t.batteryPlot, { days, count: batteryPoints.length })}
                summary={fill(t.batterySummary, {
                  count: batteryPoints.length,
                  days,
                  min: formatPercent(Math.min(...batteryValues)),
                  max: formatPercent(Math.max(...batteryValues)),
                  latest: formatPercent(lastBattery.value),
                  when: formatPastDayAndTime(lastBattery.at, now),
                })}
              />
              {shade.length > 0 && (
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                  <span aria-hidden className="inline-block h-2.5 w-3 rounded-[2px] bg-accent-tint" />
                  {t.chargingShade}
                </p>
              )}
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">{fill(t.noReadings, { days })}</p>
          )}
        </div>
        <div className="rounded-[var(--radius-card)] border border-border bg-surface p-4" data-testid="odometer-card">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-[15px]">{t.odometer}</h3>
            {lastOdometer && (
              <p className="text-right text-sm font-semibold tabular-nums">
                {fill(t.latestOdometer, { km: formatNumber(lastOdometer.value, 0), when: formatPastDayAndTime(lastOdometer.at, now) })}
              </p>
            )}
          </div>
          {lastOdometer ? (
            <TimePlot
              testId="odometer-plot"
              points={odometerPoints}
              from={from}
              to={now}
              yMin={odoLo}
              yMax={odoHi}
              yTicks={[odoLo, odoHi].map((v) => ({ value: v, label: formatNumber(v, 0) }))}
              xTicks={ticks}
              label={fill(t.odometerPlot, { days, count: odometerPoints.length })}
              summary={fill(t.odometerSummary, {
                count: odometerPoints.length,
                days,
                first: formatNumber(odometerPoints[0].value, 0),
                last: formatNumber(lastOdometer.value, 0),
              })}
            />
          ) : (
            <p className="mt-2 text-sm text-muted">{fill(t.noReadings, { days })}</p>
          )}
        </div>
        <p className="px-1 text-xs text-muted">{t.readingsFootnote}</p>
      </section>

      <DetailSection title={t.atCharger}>
        {connection.connected ? (
          <DetailRow
            label={t.lastConnected}
            value={t.connectedNow}
            sub={connection.pluggedInAt ? fill(t.connectedNowSub, { when: formatPastDayAndTime(connection.pluggedInAt, now) }) : null}
          />
        ) : (
          <DetailRow
            label={t.lastConnected}
            value={connection.pluggedInAt ? formatPastDayAndTime(connection.pluggedInAt, now) : t.none}
            sub={
              connection.pluggedInAt && connection.unpluggedAt
                ? fill(t.lastConnectedSub, {
                    duration: formatDuration((connection.unpluggedAt.getTime() - connection.pluggedInAt.getTime()) / 1000),
                  })
                : null
            }
          />
        )}
        <DetailRow
          label={t.lastCharge}
          value={lastCharge ? formatPastDayAndTime(lastCharge.endedAt ?? lastCharge.startedAt, now) : t.none}
          sub={
            lastCharge
              ? fill(lastCharge.costNok != null ? t.lastChargeSub : t.lastChargeSubNoCost, {
                  kwh: formatNumber(lastCharge.kwh!, 1),
                  kind: nb.history.tags[lastCharge.tag],
                  cost: formatNumber(Math.round(lastCharge.costNok ?? 0), 0),
                })
              : null
          }
        />
        <DetailRow
          label={t.thisMonth}
          value={monthCount === 1 ? t.thisMonthValueOne : fill(t.thisMonthValue, { count: monthCount })}
          sub={fill(t.thisMonthSub, { kwh: formatNumber(m.totalKwh, 1), cost: formatNumber(Math.round(m.totalCostNok), 0) })}
        />
      </DetailSection>

      <div className="flex flex-col gap-2" data-testid="car-charging">
        <DetailSection title={t.charging}>
          <DetailRow
            label={t.learnedPower}
            value={power.kw != null ? formatKw(power.kw) : t.none}
            sub={power.kw != null && powerCount > 0 ? learnedFrom(powerCount) : t.standard}
          />
          <DetailRow
            label={t.kwhPerPercent}
            value={fill(t.kwhPerPercentValue, { value: formatNumber(kpp.kwhPerPercent, 2) })}
            sub={kpp.learned ? learnedFrom(kppCount) : t.standardPercent}
          />
        </DetailSection>
        <DetailSection title={t.recent}>
          {recent.length === 0 ? (
            <p className="py-3 text-sm text-muted">{t.noCharges}</p>
          ) : (
            recent.map((r) => {
              const s = sampleById.get(r.id);
              return (
                <DetailRow
                  key={r.id}
                  label={formatPastDayAndTime(r.endedAt ?? r.startedAt, now)}
                  value={fill(t.recentKwh, { kwh: formatNumber(r.kwh!, 1) })}
                  sub={
                    s && s.deltaPercent > 0
                      ? fill(t.recentSub, {
                          from: formatPercent(s.before.percent),
                          to: formatPercent(s.after.percent),
                          kpp: formatNumber(s.kwh / s.deltaPercent, 2),
                        })
                      : t.recentNoReading
                  }
                />
              );
            })
          )}
        </DetailSection>
        <p className="px-1 text-xs text-muted">{t.chargingFootnote}</p>
      </div>

      <p className="px-1 text-xs text-muted">{t.footnote}</p>
    </main>
  );
}
