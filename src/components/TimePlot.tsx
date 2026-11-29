import type { SeriesPoint } from "@/lib/ui/carCharger";

// Innstillinger → Bil (D97): one of the car's own signals over time -- a dot
// per reading at its OEM time, joined by a thin line, with charging stretches
// shaded. The viewBox keeps its aspect (no stretching), so dots stay round.
// Presentational; the caller gives the labels and the summary.

const W = 320;
const H = 150;
const LEFT = 40;
const RIGHT = 8;
const TOP = 8;
const BOTTOM = 22;

export interface TimePlotProps {
  points: SeriesPoint[];
  from: Date;
  to: Date;
  yMin: number;
  yMax: number;
  /** Horizontal grid lines with their labels. */
  yTicks: { value: number; label: string }[];
  xTicks: { at: Date; label: string }[];
  /** Charging stretches to shade. */
  shade?: { from: Date; to: Date }[];
  label: string;
  summary: string;
  testId: string;
}

export function TimePlot({ points, from, to, yMin, yMax, yTicks, xTicks, shade = [], label, summary, testId }: TimePlotProps) {
  const span = Math.max(1, to.getTime() - from.getTime());
  const x = (d: Date) => LEFT + ((d.getTime() - from.getTime()) / span) * (W - LEFT - RIGHT);
  const yRange = yMax - yMin || 1;
  const y = (v: number) => TOP + (1 - (v - yMin) / yRange) * (H - TOP - BOTTOM);
  const clampX = (d: Date) => Math.min(W - RIGHT, Math.max(LEFT, x(d)));
  const line = points.map((p) => `${x(p.at).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");

  return (
    <figure className="mt-2" data-testid={testId} data-count={points.length}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
        {shade.map((s, i) => {
          const a = clampX(s.from);
          const b = clampX(s.to);
          return b > a ? (
            <rect key={i} x={a} y={TOP} width={Math.max(1.5, b - a)} height={H - TOP - BOTTOM} fill="var(--accent-tint)" data-shade />
          ) : null;
        })}
        {yTicks.map((t) => (
          <g key={t.value}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(t.value)} y2={y(t.value)} stroke="var(--divider)" strokeWidth={1} />
            <text x={LEFT - 6} y={y(t.value) + 3.5} textAnchor="end" fontSize={10} fill="var(--muted)" className="tabular-nums">
              {t.label}
            </text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <text
            key={t.at.getTime()}
            x={x(t.at)}
            y={H - 6}
            textAnchor={i === xTicks.length - 1 ? "end" : x(t.at) - LEFT < 16 ? "start" : "middle"}
            fontSize={10}
            fill="var(--muted)"
          >
            {t.label}
          </text>
        ))}
        {points.length > 1 && <polyline points={line} fill="none" stroke="var(--accent)" strokeWidth={1.25} strokeOpacity={0.6} />}
        {points.map((p) => (
          <circle key={p.at.getTime()} cx={x(p.at)} cy={y(p.value)} r={2.75} fill="var(--accent)" stroke="var(--surface)" strokeWidth={0.75} data-dot />
        ))}
      </svg>
      <figcaption className="sr-only">{summary}</figcaption>
    </figure>
  );
}
