import { PendingLink } from "@/components/Pending";
import { formatNumber } from "@/lib/datetime";
import { fill, nb } from "@/lib/i18n/nb";
import type { WeekKm } from "@/lib/ui/carCharger";

// Pieces shared by the Innsikt month and year views (HANDOFF §5, §6c, §6d).

const t = nb.insights;

export function Kpi({ label, value, sub }: { label: string; value: string; sub: string | null }) {
  return (
    <div className="rounded-[var(--radius-card)] border border-border bg-surface p-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 text-[26px] leading-tight font-semibold tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
    </div>
  );
}

export function PersonBar({
  name,
  kwh,
  costNok,
  max,
  muted,
}: {
  name: string;
  kwh: number;
  costNok: number;
  max: number;
  muted?: boolean;
}) {
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[15px] font-semibold">{name}</span>
        <span className="text-sm text-muted tabular-nums">
          {fill(t.personRow, { kwh: formatNumber(kwh, 1), kr: formatNumber(Math.round(costNok), 0) })}
        </span>
      </div>
      <div className="h-2 rounded-full bg-track">
        <div
          className={`h-2 rounded-full ${muted ? "bg-ring-muted" : "bg-accent"}`}
          style={{ width: `${max > 0 ? (kwh / max) * 100 : 0}%` }}
        />
      </div>
    </li>
  );
}

/** The kWh and kr each row of Per person shows -- a month's or a year's. */
export interface PersonSplit {
  perPerson: { userId: string; kwh: number; costNok: number }[];
  guestKwh: number;
  guestCostNok: number;
  smartKwh: number;
  smartCostNok: number;
  automaticKwh: number;
  automaticCostNok: number;
  importedKwh: number;
  importedCostNok: number;
}

export function PerPersonCard({ split: m, nameById }: { split: PersonSplit; nameById: Map<string, string> }) {
  const max = Math.max(...m.perPerson.map((p) => p.kwh), m.guestKwh, m.automaticKwh, m.smartKwh, m.importedKwh, 0);
  if (max <= 0) return null;
  return (
    <section className="rounded-[var(--radius-card)] border border-border bg-surface p-4">
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.04em] text-muted">{t.perPerson}</h2>
      <ul className="flex flex-col gap-4">
        {m.perPerson.map((p) => (
          <PersonBar key={p.userId} name={nameById.get(p.userId) ?? "–"} kwh={p.kwh} costNok={p.costNok} max={max} />
        ))}
        {m.guestKwh > 0 && <PersonBar name={t.guest} kwh={m.guestKwh} costNok={m.guestCostNok} max={max} muted />}
        {m.smartKwh > 0 && <PersonBar name={t.smart} kwh={m.smartKwh} costNok={m.smartCostNok} max={max} muted />}
        {m.automaticKwh > 0 && (
          <PersonBar name={t.automatic} kwh={m.automaticKwh} costNok={m.automaticCostNok} max={max} muted />
        )}
        {m.importedKwh > 0 && (
          <PersonBar name={t.imported} kwh={m.importedKwh} costNok={m.importedCostNok} max={max} muted />
        )}
      </ul>
    </section>
  );
}

export function DriveFigure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-[15px] font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** Title, the car label and the Måned | År control (HANDOFF §6c, §6d). */
export function InsightsHeader({
  carName,
  period,
  monthHref,
  yearHref,
}: {
  carName: string | null;
  period: "month" | "year";
  monthHref: string;
  yearHref: string;
}) {
  const segment = (active: boolean) =>
    `flex h-10 items-center justify-center rounded-[10px] text-sm font-semibold ${
      active ? "bg-surface text-text shadow-sm" : "text-muted"
    }`;
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-[28px] font-semibold">{t.title}</h1>
        {carName && (
          // With one car a label, not a picker (HANDOFF.md §6c).
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-surface-2 px-3 py-1 text-sm font-semibold">{carName}</span>
            <span className="text-xs text-muted">{t.car.chipNote}</span>
          </p>
        )}
      </div>
      <nav aria-label={t.periodLabel} className="grid grid-cols-2 gap-1 rounded-[var(--radius-chip)] bg-surface-2 p-1">
        <PendingLink href={monthHref} aria-current={period === "month" ? "page" : undefined} className={segment(period === "month")}>
          {t.periodMonth}
        </PendingLink>
        <PendingLink href={yearHref} aria-current={period === "year" ? "page" : undefined} className={segment(period === "year")}>
          {t.periodYear}
        </PendingLink>
      </nav>
    </div>
  );
}

/** ‹ label › -- `next` null at the newest period. */
export function PeriodNav({
  label,
  prevHref,
  prevLabel,
  nextHref,
  nextLabel,
}: {
  label: string;
  prevHref: string;
  prevLabel: string;
  nextHref: string | null;
  nextLabel: string;
}) {
  const arrow = "flex h-11 w-11 items-center justify-center rounded-full text-xl text-text-2";
  return (
    <nav className="flex items-center justify-between">
      <PendingLink href={prevHref} aria-label={prevLabel} className={arrow}>
        ‹
      </PendingLink>
      <span className="text-[17px] font-semibold">{label}</span>
      {nextHref ? (
        <PendingLink href={nextHref} aria-label={nextLabel} className={arrow}>
          ›
        </PendingLink>
      ) : (
        <span className="h-11 w-11" aria-hidden />
      )}
    </nav>
  );
}

export function PriceNote({ grid }: { grid: boolean }) {
  return (
    <p className="px-1 text-xs text-muted">
      {grid ? t.priceNoteGrid : t.priceNoteNoGrid}{" "}
      <PendingLink href="/settings#price" hint="inline" className="inline-flex items-center gap-1 font-semibold text-accent">
        {t.changePriceLink}
      </PendingLink>
    </p>
  );
}

/** "+12 %" / "−3 %" / "±0 %", with U+202F before the % (owner, 2026-11-13). */
export function signedPercent(change: number): string {
  return `${change > 0 ? "+" : change < 0 ? "−" : "±"}${Math.abs(change)} %`;
}

/** Km per week (D97, moved from Innstillinger → Bil): Innsikt's bar style, the newest week dashed while it's still running. */
export function WeekBars({ weeks }: { weeks: WeekKm[] }) {
  const td = t.drive;
  const max = Math.max(1, ...weeks.map((w) => w.km ?? 0));
  if (weeks.every((w) => w.km == null)) return null;
  return (
    <div className="mt-3 border-t border-divider pt-3">
      <h3 className="text-xs text-muted">{td.perWeek}</h3>
      <div role="list" aria-label={td.perWeek} className="mt-2 flex h-28 items-stretch gap-2" data-testid="week-bars">
        {weeks.map((w) => {
          const km = w.km ?? 0;
          return (
            <div
              key={w.weekStart}
              role="listitem"
              aria-label={w.km != null ? fill(td.weekBar, { week: w.week, km: formatNumber(km, 0) }) : fill(td.weekBarNone, { week: w.week })}
              className="flex min-w-0 flex-1 flex-col items-center gap-1"
            >
              <div className="flex w-full flex-1 flex-col items-center justify-end gap-1">
                {w.km != null && <span className="text-[10px] text-muted tabular-nums">{formatNumber(km, 0)}</span>}
                <div
                  className={`w-full rounded-t-[3px] ${w.current ? "border border-b-0 border-dashed border-accent bg-accent-tint" : "bg-bar-muted"}`}
                  style={{ height: km > 0 ? `${Math.max(4, (km / max) * 100)}%` : w.current ? "4px" : 0 }}
                />
              </div>
              <span aria-hidden className="text-[11px] text-muted">
                {fill(td.weekLabel, { week: w.week })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
