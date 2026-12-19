/**
 * Step 19: the widget library's ONE way to turn values into text, so every
 * widget shows money, counts and months the same way.
 *
 * Everything here returns plain strings that React renders as TEXT. Nothing is
 * ever HTML (ARCHITECTURE.md R6, book lesson 20.7).
 */
import { displayText } from "../shared/host.ts";

export { displayText };

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

/** A finite number, or 0 (cells can arrive as strings from Postgres numerics). */
export function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 12345.5 -> "12,345.50", with the currency code when one is given ("PKR 12,345.50"). */
export function formatMoney(value: unknown, currency?: string): string {
  const text = money.format(toNumber(value));
  return currency ? `${currency} ${text}` : text;
}

/** 1234 -> "1,234". */
export function formatCount(value: unknown): string {
  return whole.format(toNumber(value));
}

export type ValueKind = "text" | "count" | "money" | "date";

/** One table cell or KPI value as text. */
export function formatValue(value: unknown, kind: ValueKind, currency?: string): string {
  if (value === null || value === undefined) return "";
  if (kind === "money") return formatMoney(value, currency);
  if (kind === "count") return formatCount(value);
  return displayText(value);
}

/** The change from previous to value as "+12.5%" or "-3.0%"; null when there is nothing to compare with. */
export function percentChange(value: number, previous: number | null): string | null {
  if (previous === null || previous === 0) return null;
  const pct = ((value - previous) / Math.abs(previous)) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" -> "Mar 26". Plain string work, so no time zone can shift the month. */
export function shortMonth(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const name = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && name ? `${name} ${match[1]!.slice(2)}` : month;
}

/** Cut long names so a chart keeps its shape; the full name stays in the tooltip and the table. */
export function shorten(text: string, max = 28): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
