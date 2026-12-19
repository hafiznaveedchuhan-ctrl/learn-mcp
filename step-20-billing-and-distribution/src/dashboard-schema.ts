/**
 * Step 19: the APPROVED PARTS of the dashboard (DASHBOARD.md, book lesson 20.10).
 *
 * The dashboard is "approved parts", not an open screen: the model chooses
 * WHICH sections to show (show_sales_dashboard's `sections`), the server fills
 * them with the caller's company data, and every block must match ONE of the
 * types below. Nothing else can leave the server: this schema is the tool's
 * outputSchema, and the server parses every result with it before returning
 * (src/dashboard.ts). The widget parses each block again and shows anything it
 * doesn't recognise as plain text (widgets/src/lib/BlockView.tsx).
 *
 * Pure Zod with no Worker imports, so the server AND the widget import this
 * one file: the two sides can't disagree about a block's shape.
 *
 * Caps keep every result small enough for a chat (book lesson 20.8): totals
 * and a few rows, never every order.
 */
import { z } from "zod";

export const MAX_BLOCKS = 8;
export const MAX_TABLE_ROWS = 25;
export const MAX_TABLE_COLUMNS = 6;
export const MAX_BARS = 24;
const MAX_LABEL = 120;
const MAX_TEXT = 600;

const label = z.string().max(MAX_LABEL);

/** How a number is shown: money in the company's currency, or a whole count. */
export const VALUE_FORMATS = ["money", "count"] as const;

/** One headline number, with the previous period's value when there is one. */
export const kpiBlockSchema = z.strictObject({
  type: z.literal("kpi"),
  title: label,
  value: z.number(),
  format: z.enum(VALUE_FORMATS),
  /** The same number for the period before, to show the change. Null when there is none. */
  previous: z.number().nullable(),
  /** e.g. "vs Jul to Sep 2026". */
  note: label.optional(),
});

export const COLUMN_KINDS = ["text", "count", "money", "date"] as const;

/** Rows of labelled columns. Cells are text or numbers only, rendered as text. */
export const tableBlockSchema = z.strictObject({
  type: z.literal("table"),
  title: label,
  subtitle: label.optional(),
  columns: z
    .array(z.strictObject({ key: z.string().max(40), label: z.string().max(40), kind: z.enum(COLUMN_KINDS) }))
    .min(1)
    .max(MAX_TABLE_COLUMNS),
  rows: z.array(z.record(z.string(), z.union([z.string().max(MAX_LABEL), z.number(), z.null()]))).max(MAX_TABLE_ROWS),
  /** Shown when rows is empty, e.g. "No imports yet." */
  empty: label.optional(),
});

/** Bars: by month (vertical, oldest first) or ranked (horizontal, highest first). */
export const chartBlockSchema = z.strictObject({
  type: z.literal("chart"),
  title: label,
  subtitle: label.optional(),
  layout: z.enum(["months", "ranked"]),
  format: z.enum(VALUE_FORMATS),
  bars: z
    .array(
      z.strictObject({
        label,
        value: z.number(),
        /** A forecast bar: drawn differently AND labelled "estimate" in words. */
        estimate: z.boolean().optional(),
      }),
    )
    .max(MAX_BARS),
});

/** A short note: an explanation, a caveat, or "no sales in this period". */
export const textBlockSchema = z.strictObject({
  type: z.literal("text"),
  text: z.string().max(MAX_TEXT),
});

export const BLOCK_TYPES = ["kpi", "table", "chart", "text"] as const;

/** Exactly one of the approved block types (practice question 13). */
export const blockSchema = z.discriminatedUnion("type", [kpiBlockSchema, tableBlockSchema, chartBlockSchema, textBlockSchema]);
export type Block = z.infer<typeof blockSchema>;
export type KpiBlock = z.infer<typeof kpiBlockSchema>;
export type TableBlock = z.infer<typeof tableBlockSchema>;
export type ChartBlock = z.infer<typeof chartBlockSchema>;
export type TextBlock = z.infer<typeof textBlockSchema>;

/** The whole dashboard: what show_sales_dashboard, compare_periods and get_sales_forecast return. */
export const dashboardSchema = z.strictObject({
  /** Which tool made it, so the widget can re-run the same tool when the user changes the period. */
  view: z.enum(["dashboard", "comparison", "forecast"]),
  title: label,
  /** The exact dates used, always stated (calendar periods, UTC). Null when the view has no single period. */
  period: z.strictObject({ name: z.string().max(40), label, from: z.string().max(10), to: z.string().max(10) }).nullable(),
  /** The company's currency code from its settings, e.g. "PKR". */
  currency: z.string().max(10),
  blocks: z.array(blockSchema).min(1).max(MAX_BLOCKS),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
