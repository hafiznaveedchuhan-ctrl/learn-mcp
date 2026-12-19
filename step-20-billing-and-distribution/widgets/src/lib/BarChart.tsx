/**
 * Step 19: BarChart, plain SVG drawn by React (no chart library), moved here
 * from step 09's sales chart so every widget draws bars the same way.
 *
 * - layout "months": vertical bars, oldest to newest (a trend).
 * - layout "ranked": horizontal bars, highest first (top products or customers).
 * - A bar with `estimate: true` is a forecast: drawn outlined AND labelled
 *   "estimate" in words, so it can't be mistaken for an actual sale.
 * Every value is also written next to its bar, and the SVG has a title and a
 * one-sentence description for screen readers.
 */
import { useId } from "react";
import { displayText, formatValue, shortMonth, shorten } from "./format.ts";

export interface Bar {
  label: string;
  value: number;
  estimate?: boolean;
}

export interface BarChartProps {
  title: string;
  subtitle?: string;
  layout: "months" | "ranked";
  format: "money" | "count";
  bars: Bar[];
  currency?: string;
}

function describe(bars: Bar[], format: "money" | "count", currency?: string): string {
  if (bars.length === 0) return "No data.";
  let high = bars[0]!;
  let low = bars[0]!;
  for (const b of bars) {
    if (b.value > high.value) high = b;
    if (b.value < low.value) low = b;
  }
  const estimates = bars.filter((b) => b.estimate).length;
  const est = estimates > 0 ? ` ${estimates} bar(s) are estimates.` : "";
  return `${bars.length} bars. Highest: ${high.label}, ${formatValue(high.value, format, currency)}. Lowest: ${low.label}, ${formatValue(low.value, format, currency)}.${est}`;
}

const V = { slot: 64, bar: 40, height: 180, top: 18, bottom: 36 };

function MonthBars({ title, bars, format, currency }: BarChartProps) {
  const titleId = useId();
  const descId = useId();
  const max = Math.max(...bars.map((b) => b.value), 0);
  // Few bars get wider slots (up to 120 px), so a 3-month chart is still about 360 px wide.
  const slot = Math.min(120, Math.max(V.slot, Math.floor(360 / Math.max(bars.length, 1))));
  const barWidth = Math.round(slot * 0.6);
  const width = Math.max(bars.length, 1) * slot;
  const total = V.top + V.height + V.bottom;
  const many = bars.length > 12;
  const baseline = V.top + V.height;
  return (
    <div className="chart">
      <svg
        role="img"
        aria-labelledby={`${titleId} ${descId}`}
        viewBox={`0 0 ${width} ${total}`}
        // Its own size (not "100%"): a 3-bar chart stretched to a wide host is far too tall
        // (step 19 first eval pass, ChatGPT). theme.css lets it shrink on a narrow screen.
        className={many ? "wide" : undefined}
        width={width}
        height={total}
        preserveAspectRatio="xMinYMin meet"
      >
        <title id={titleId}>{title}</title>
        <desc id={descId}>{describe(bars, format, currency)}</desc>
        {bars.map((b, i) => {
          const value = Math.max(0, b.value);
          const h = max > 0 ? (value / max) * V.height : 0;
          const x = i * slot + (slot - barWidth) / 2;
          const centre = i * slot + slot / 2;
          return (
            <g key={`${b.label}-${i}`}>
              {h > 0 && (
                <rect className={b.estimate ? "bar estimate" : "bar"} x={x} y={baseline - h} width={barWidth} height={h}>
                  <title>{`${b.label}: ${formatValue(value, format, currency)}${b.estimate ? " (estimate)" : ""}`}</title>
                </rect>
              )}
              <text className="label" x={centre} y={baseline - h - 4} textAnchor="middle">
                {formatValue(value, "count")}
              </text>
              <text className="label sub" x={centre} y={baseline + 14} textAnchor="middle">
                {many ? shortMonth(b.label) : b.label}
              </text>
              {b.estimate && (
                <text className="label sub" x={centre} y={baseline + 28} textAnchor="middle">
                  estimate
                </text>
              )}
            </g>
          );
        })}
        <line className="axis" x1={0} y1={baseline} x2={width} y2={baseline} />
      </svg>
    </div>
  );
}

const H = { row: 26, bar: 16, labelWidth: 190, barWidth: 300, valueWidth: 130 };

function RankedBars({ title, bars, format, currency }: BarChartProps) {
  const titleId = useId();
  const descId = useId();
  const max = Math.max(...bars.map((b) => b.value), 0);
  const width = H.labelWidth + H.barWidth + H.valueWidth;
  const height = bars.length * H.row + 4;
  return (
    <div className="chart">
      <svg role="img" aria-labelledby={`${titleId} ${descId}`} viewBox={`0 0 ${width} ${height}`} width="100%">
        <title id={titleId}>{title}</title>
        <desc id={descId}>{describe(bars, format, currency)}</desc>
        {bars.map((b, i) => {
          const value = Math.max(0, b.value);
          const w = max > 0 ? (value / max) * H.barWidth : 0;
          const y = i * H.row + (H.row - H.bar) / 2;
          const textY = i * H.row + H.row / 2 + 4;
          return (
            <g key={`${b.label}-${i}`}>
              <text className="label" x={0} y={textY}>
                <title>{b.label}</title>
                {shorten(b.label)}
              </text>
              {w > 0 && (
                <rect className={b.estimate ? "bar estimate" : "bar"} x={H.labelWidth} y={y} width={w} height={H.bar}>
                  <title>{`${b.label}: ${formatValue(value, format, currency)}`}</title>
                </rect>
              )}
              <text className="label" x={H.labelWidth + w + 6} y={textY}>
                {formatValue(value, format)}
                {b.estimate ? " (estimate)" : ""}
              </text>
            </g>
          );
        })}
        <line className="axis" x1={H.labelWidth} y1={0} x2={H.labelWidth} y2={height} />
      </svg>
    </div>
  );
}

export function BarChart(input: BarChartProps) {
  // Names arrive wrapped «like this» (a warning for the MODEL); people see the plain name, as text.
  const props = { ...input, bars: input.bars.map((b) => ({ ...b, label: displayText(b.label) })) };
  return (
    <div className="block">
      <h3>
        {props.title}
        {props.subtitle ? <span className="sub"> · {props.subtitle}</span> : null}
      </h3>
      {props.bars.length === 0 ? (
        <p className="sub">No data in this range.</p>
      ) : props.layout === "months" ? (
        <MonthBars {...props} />
      ) : (
        <RankedBars {...props} />
      )}
    </div>
  );
}
