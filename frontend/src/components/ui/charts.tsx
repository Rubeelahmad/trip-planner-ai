"use client";

/**
 * Lightweight, dependency-free SVG charts for the dashboards. Rendered at
 * the container's real pixel width (ResizeObserver) so text never gets
 * stretched, and themed via CSS variables.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      setWidth((prev) => (prev === w ? prev : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Rounds a max value up to a "nice" axis ceiling (1, 2, 2.5, 5 × 10^n). */
function niceCeil(value: number): number {
  if (value <= 0) return 4;
  const exp = Math.floor(Math.log10(value));
  const base = 10 ** exp;
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * base >= value) return m * base;
  }
  return 10 * base;
}

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
}

export function AreaChart({
  data,
  series,
  xKey,
  height = 220,
  formatX = (v) => v,
  formatY = (v) => String(v),
}: {
  data: Record<string, string | number>[];
  series: ChartSeries[];
  xKey: string;
  height?: number;
  formatX?: (value: string) => string;
  formatY?: (value: number) => string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradientPrefix = `area${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const pad = { top: 12, right: 12, bottom: 26, left: 36 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;

  const maxY = useMemo(() => {
    let m = 0;
    for (const d of data) for (const s of series) m = Math.max(m, Number(d[s.key]) || 0);
    return niceCeil(m);
  }, [data, series]);

  const x = (i: number) => pad.left + (data.length <= 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const y = (v: number) => pad.top + innerH - (v / maxY) * innerH;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * maxY);
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(innerW / 70))));

  function onMove(e: React.MouseEvent<SVGRectElement>) {
    if (!data.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - rect.left) / Math.max(1, rect.width);
    setHover(Math.min(data.length - 1, Math.max(0, Math.round(rel * (data.length - 1)))));
  }

  const hovered = hover !== null ? data[hover] : null;

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} className="overflow-visible">
          <defs>
            {series.map((s) => (
              <linearGradient key={s.key} id={`${gradientPrefix}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
                <stop offset="100%" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeDasharray={t === 0 ? undefined : "3 4"} />
              <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-[var(--muted)] text-[10px]">
                {formatY(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) =>
            i % labelEvery === 0 || i === data.length - 1 ? (
              <text key={i} x={x(i)} y={height - 6} textAnchor="middle" className="fill-[var(--muted)] text-[10px]">
                {formatX(String(d[xKey]))}
              </text>
            ) : null
          )}
          {series.map((s) => {
            if (!data.length) return null;
            const line = data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(Number(d[s.key]) || 0)}`).join(" ");
            const area = `${line} L${x(data.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
            return (
              <g key={s.key}>
                <path d={area} fill={`url(#${gradientPrefix}-${s.key})`} />
                <path d={line} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            );
          })}
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + innerH} stroke="var(--muted)" strokeOpacity={0.4} />
              {series.map((s) => (
                <circle key={s.key} cx={x(hover)} cy={y(Number(data[hover][s.key]) || 0)} r={4} fill="var(--surface)" stroke={s.color} strokeWidth={2} />
              ))}
            </g>
          )}
          <rect
            x={pad.left}
            y={pad.top}
            width={innerW}
            height={innerH}
            fill="transparent"
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
          />
        </svg>
      )}
      {hovered && hover !== null && (
        <div
          className="pointer-events-none absolute top-1 z-10 min-w-[140px] rounded-xl border border-border bg-surface px-3 py-2 text-xs shadow-lg"
          style={{
            left: Math.min(Math.max(x(hover) - 70, 0), Math.max(0, width - 150)),
          }}
        >
          <p className="mb-1 font-semibold">{formatX(String(hovered[xKey]))}</p>
          {series.map((s) => (
            <p key={s.key} className="flex items-center justify-between gap-3 text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="font-semibold text-foreground tabular-nums">{Number(hovered[s.key]) || 0}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function ChartLegend({ series }: { series: ChartSeries[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
      {series.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

export function BarChart({
  data,
  height = 200,
  color = "var(--brand)",
  formatValue = (v) => String(v),
}: {
  data: { label: string; value: number }[];
  height?: number;
  color?: string;
  formatValue?: (value: number) => string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { top: 22, bottom: 24 };
  const innerH = height - pad.top - pad.bottom;
  const max = niceCeil(Math.max(0, ...data.map((d) => d.value)));
  const slot = data.length ? width / data.length : 0;
  const barW = Math.min(44, slot * 0.58);

  return (
    <div ref={ref} className="w-full" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height}>
          <line x1={0} x2={width} y1={pad.top + innerH} y2={pad.top + innerH} stroke="var(--border)" />
          {data.map((d, i) => {
            const h = max ? (d.value / max) * innerH : 0;
            const cx = slot * i + slot / 2;
            const active = hover === i;
            return (
              <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <rect x={slot * i} y={0} width={slot} height={height} fill="transparent" />
                <rect
                  x={cx - barW / 2}
                  y={pad.top + innerH - Math.max(h, d.value > 0 ? 3 : 0)}
                  width={barW}
                  height={Math.max(h, d.value > 0 ? 3 : 0)}
                  rx={6}
                  fill={color}
                  opacity={hover === null || active ? 1 : 0.45}
                />
                {(active || data.length <= 8) && d.value > 0 && (
                  <text x={cx} y={pad.top + innerH - h - 6} textAnchor="middle" className="fill-[var(--foreground)] text-[10px] font-semibold">
                    {formatValue(d.value)}
                  </text>
                )}
                <text x={cx} y={height - 6} textAnchor="middle" className="fill-[var(--muted)] text-[10px]">
                  {d.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

export function BarList({
  items,
  formatValue = (v) => String(v),
  color = "var(--brand)",
  emptyLabel = "No data yet",
}: {
  items: { label: ReactNode; value: number; secondary?: ReactNode }[];
  formatValue?: (value: number) => string;
  color?: string;
  emptyLabel?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <p className="py-6 text-center text-xs text-muted">{emptyLabel}</p>;
  return (
    <ul className="space-y-2.5">
      {items.map((item, i) => (
        <li key={i}>
          <div className="mb-1 flex items-center justify-between gap-3 text-xs">
            <span className="truncate font-medium">{item.label}</span>
            <span className="flex shrink-0 items-center gap-2 tabular-nums">
              {item.secondary && <span className="text-muted">{item.secondary}</span>}
              <span className="font-semibold">{formatValue(item.value)}</span>
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-foreground/6">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${Math.max(2, (item.value / max) * 100)}%`, background: color }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function FunnelChart({ steps }: { steps: { label: string; value: number; hint?: string }[] }) {
  const top = Math.max(1, steps[0]?.value ?? 1);
  return (
    <ol className="space-y-3">
      {steps.map((step, i) => {
        const prev = i > 0 ? steps[i - 1].value : null;
        const conv = prev ? Math.round((step.value / prev) * 100) : null;
        const pct = Math.max(3, (step.value / top) * 100);
        return (
          <li key={step.label}>
            <div className="mb-1 flex items-center justify-between gap-2 text-xs">
              <span className="font-medium">
                <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  {i + 1}
                </span>
                {step.label}
              </span>
              <span className="flex items-center gap-2 tabular-nums">
                {conv !== null && (
                  <span className={clsx("rounded-md px-1.5 py-0.5 text-[10px] font-semibold", conv >= 30 ? "bg-success/12 text-success" : "bg-foreground/6 text-muted")}>
                    {conv}% of previous
                  </span>
                )}
                <span className="font-semibold">{step.value.toLocaleString("en-US")}</span>
              </span>
            </div>
            <div className="h-7 overflow-hidden rounded-lg bg-foreground/5">
              <div
                className="flex h-full items-center rounded-lg px-2 text-[10px] font-semibold text-white transition-all"
                style={{
                  width: `${pct}%`,
                  background: `color-mix(in srgb, var(--brand) ${100 - i * 16}%, var(--accent))`,
                }}
              >
                {step.hint}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function DonutChart({
  segments,
  size = 132,
  centerLabel,
  centerValue,
}: {
  segments: { label: string; value: number; color: string }[];
  size?: number;
  centerLabel?: string;
  centerValue?: ReactNode;
}) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  const r = size / 2 - 10;
  const c = 2 * Math.PI * r;
  const arcs = segments.map((s, i) => {
    const before = segments.slice(0, i).reduce((a, p) => a + p.value, 0);
    return { ...s, len: total ? (s.value / total) * c : 0, offset: total ? (before / total) * c : 0 };
  });
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={14} />
          {total > 0 &&
            arcs.map((s) => (
              <circle
                key={s.label}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={14}
                strokeDasharray={`${s.len} ${c - s.len}`}
                strokeDashoffset={-s.offset}
              />
            ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl font-bold tabular-nums">{centerValue ?? total}</span>
          {centerLabel && <span className="text-[10px] text-muted">{centerLabel}</span>}
        </div>
      </div>
      <ul className="w-full space-y-1.5 text-xs">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
            <span className="font-semibold tabular-nums">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const CHART_COLORS = {
  brand: "var(--brand)",
  accent: "var(--accent)",
  sky: "#0ea5e9",
  success: "var(--success)",
  violet: "#8b5cf6",
  warning: "var(--warning)",
  muted: "var(--muted)",
};
