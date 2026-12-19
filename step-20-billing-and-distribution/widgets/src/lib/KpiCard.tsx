/**
 * Step 19: KpiCard, one headline number and its change against the previous
 * period. The change is written in words ("+12.5% vs Jul to Sep 2026"), so
 * colour is only a second cue.
 */
import { formatValue, percentChange } from "./format.ts";

export interface KpiCardProps {
  title: string;
  value: number;
  format: "money" | "count";
  /** The same number for the period before; null when there is none. */
  previous: number | null;
  /** e.g. "vs Jul to Sep 2026". */
  note?: string;
  currency?: string;
}

export function KpiCard({ title, value, format, previous, note, currency }: KpiCardProps) {
  const change = percentChange(value, previous);
  const direction = previous === null || value === previous ? "same" : value > previous ? "up" : "down";
  const arrow = direction === "up" ? "▲ up" : direction === "down" ? "▼ down" : "no change";
  return (
    <div className="kpi">
      <div className="kpi-title">{title}</div>
      <div className="kpi-value">{formatValue(value, format, currency)}</div>
      {previous !== null && (
        <div className={`kpi-change ${direction}`}>
          {arrow}
          {change ? ` ${change}` : ""}
          {note ? ` ${note}` : ""}
          {` (was ${formatValue(previous, format, currency)})`}
        </div>
      )}
      {previous === null && note && <div className="kpi-change sub">{note}</div>}
    </div>
  );
}

/** Several KPI cards side by side. */
export function KpiRow({ cards, currency }: { cards: KpiCardProps[]; currency?: string }) {
  return (
    <div className="kpis">
      {cards.map((card, i) => (
        <KpiCard key={`${card.title}-${i}`} {...card} currency={currency} />
      ))}
    </div>
  );
}
