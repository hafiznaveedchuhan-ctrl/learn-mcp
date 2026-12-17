/**
 * Step 09, Phase D: the SalesChart widget, shown with get_sales_summary results.
 *
 * - The data comes ONLY from the tool result: get_sales_summary ran as the
 *   signed-in user's company (forTenant), so this page shows nothing else.
 * - The "By month / By product / By customer" buttons ask the HOST to call
 *   get_sales_summary again (callServerTool), so each call is checked on the
 *   server like any other: company from the token, membership re-checked.
 * - The chart is plain SVG drawn by React: no chart library. Every value is
 *   written as text next to its bar, and "Show as table" repeats the numbers
 *   in a real table, so nothing depends on colour or on seeing the bars.
 * - Every value is rendered by React as TEXT ({value}), never as HTML.
 */
import { StrictMode, useEffect, useId, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import { displayText, toResultView, useHostApp, type ToolResultView } from "../shared/host.ts";
import "./sales-chart.css";

/** get_sales_summary's structuredContent (src/server.ts outputSchema), checked before use. */
const SUMMARY_BY = ["month", "product", "customer"] as const;
type By = (typeof SUMMARY_BY)[number];
const cell = z.union([z.string(), z.number(), z.null()]);
const SummarySchema = z.object({
  by: z.enum(SUMMARY_BY),
  rows: z.array(z.record(z.string(), cell)),
  totals: z.object({ orders: z.number(), revenue: z.number() }),
});
type Summary = z.infer<typeof SummarySchema>;
type Row = Summary["rows"][number];

const BUTTON_LABELS: Record<By, string> = { month: "By month", product: "By product", customer: "By customer" };
const TITLES: Record<By, string> = {
  month: "Revenue by month",
  product: "Top products by revenue",
  customer: "Top customers by spend",
};

/** The columns of "Show as table", per grouping (the SQL column names in src/queries.ts). */
const COLUMNS: Record<By, Array<{ key: string; label: string; kind: "text" | "count" | "money" }>> = {
  month: [
    { key: "month", label: "Month", kind: "text" },
    { key: "orders", label: "Orders", kind: "count" },
    { key: "revenue", label: "Revenue", kind: "money" },
  ],
  product: [
    { key: "product", label: "Product", kind: "text" },
    { key: "units", label: "Units", kind: "count" },
    { key: "revenue", label: "Revenue", kind: "money" },
  ],
  customer: [
    { key: "customer", label: "Customer", kind: "text" },
    { key: "city", label: "City", kind: "text" },
    { key: "orders", label: "Orders", kind: "count" },
    { key: "spend", label: "Spend", kind: "money" },
  ],
};

/** customer rows call their money "spend"; month and product rows call it "revenue". */
function valueKey(by: By): string {
  return by === "customer" ? "spend" : "revenue";
}

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function formatCell(value: unknown, kind: "text" | "count" | "money"): string {
  if (kind === "money") return money.format(toNumber(value));
  return displayText(value);
}

/** Cut long names so the chart keeps its shape; the full name stays in the bar's tooltip and the table. */
function shorten(text: string, max = 28): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" -> "Mar 26". Plain string work, so no time zone can shift the month. */
function shortMonth(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const name = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && name ? `${name} ${match[1]!.slice(2)}` : month;
}

interface Point {
  /** What the chart prints under or beside the bar. */
  label: string;
  /** The full name, for the tooltip. */
  full: string;
  value: number;
}

function toPoints(data: Summary): Point[] {
  const key = valueKey(data.by);
  return data.rows.map((row: Row) => {
    let full: string;
    if (data.by === "month") full = displayText(row.month);
    else if (data.by === "product") full = displayText(row.product);
    else full = row.city ? `${displayText(row.customer)} · ${displayText(row.city)}` : displayText(row.customer);
    return { label: full, full, value: Math.max(0, toNumber(row[key])) };
  });
}

/** One sentence for screen readers: the highest and lowest row. */
function describe(points: Point[]): string {
  if (points.length === 0) return "No data.";
  let high = points[0]!;
  let low = points[0]!;
  for (const p of points) {
    if (p.value > high.value) high = p;
    if (p.value < low.value) low = p;
  }
  return `${points.length} bars. Highest: ${high.full}, ${money.format(high.value)}. Lowest: ${low.full}, ${money.format(low.value)}.`;
}

// --- Month: vertical bars, oldest to newest ----------------------------------

const V = { slot: 64, bar: 40, height: 180, top: 18, bottom: 24 };

function MonthBars({ points, title }: { points: Point[]; title: string }) {
  const titleId = useId();
  const descId = useId();
  const max = Math.max(...points.map((p) => p.value), 0);
  const width = points.length * V.slot;
  const total = V.top + V.height + V.bottom;
  const many = points.length > 12;
  const baseline = V.top + V.height;
  return (
    <div className="chart">
      <svg
        role="img"
        aria-labelledby={`${titleId} ${descId}`}
        viewBox={`0 0 ${width} ${total}`}
        // Up to 12 months fit the host's width; more keep their size and scroll.
        width={many ? width : "100%"}
        height={many ? total : undefined}
        preserveAspectRatio="xMinYMin meet"
      >
        <title id={titleId}>{title}</title>
        <desc id={descId}>{describe(points)}</desc>
        {points.map((p, i) => {
          const h = max > 0 ? (p.value / max) * V.height : 0;
          const x = i * V.slot + (V.slot - V.bar) / 2;
          const centre = i * V.slot + V.slot / 2;
          return (
            <g key={`${p.full}-${i}`}>
              {h > 0 && (
                <rect className="bar" x={x} y={baseline - h} width={V.bar} height={h}>
                  <title>{`${p.full}: ${money.format(p.value)}`}</title>
                </rect>
              )}
              <text className="label" x={centre} y={baseline - h - 4} textAnchor="middle">
                {whole.format(p.value)}
              </text>
              <text className="label sub" x={centre} y={baseline + 16} textAnchor="middle">
                {many ? shortMonth(p.label) : p.label}
              </text>
            </g>
          );
        })}
        <line className="axis" x1={0} y1={baseline} x2={width} y2={baseline} />
      </svg>
    </div>
  );
}

// --- Product and customer: horizontal bars, highest first --------------------

const H = { row: 26, bar: 16, labelWidth: 190, barWidth: 300, valueWidth: 100 };

function RankedBars({ points, title }: { points: Point[]; title: string }) {
  const titleId = useId();
  const descId = useId();
  const max = Math.max(...points.map((p) => p.value), 0);
  const width = H.labelWidth + H.barWidth + H.valueWidth;
  const height = points.length * H.row + 4;
  return (
    <div className="chart">
      <svg role="img" aria-labelledby={`${titleId} ${descId}`} viewBox={`0 0 ${width} ${height}`} width="100%">
        <title id={titleId}>{title}</title>
        <desc id={descId}>{describe(points)}</desc>
        {points.map((p, i) => {
          const w = max > 0 ? (p.value / max) * H.barWidth : 0;
          const y = i * H.row + (H.row - H.bar) / 2;
          const textY = i * H.row + H.row / 2 + 4;
          return (
            <g key={`${p.full}-${i}`}>
              <text className="label" x={0} y={textY}>
                <title>{p.full}</title>
                {shorten(p.label)}
              </text>
              {w > 0 && (
                <rect className="bar" x={H.labelWidth} y={y} width={w} height={H.bar}>
                  <title>{`${p.full}: ${money.format(p.value)}`}</title>
                </rect>
              )}
              <text className="label" x={H.labelWidth + w + 6} y={textY}>
                {money.format(p.value)}
              </text>
            </g>
          );
        })}
        <line className="axis" x1={H.labelWidth} y1={0} x2={H.labelWidth} y2={height} />
      </svg>
    </div>
  );
}

// --- The widget ---------------------------------------------------------------

function DataTable({ data, title }: { data: Summary; title: string }) {
  const columns = COLUMNS[data.by];
  return (
    <details>
      <summary>Show as table</summary>
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.kind === "text" ? undefined : "num"}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key} className={c.kind === "text" ? undefined : "num"}>
                  {formatCell(row[c.key], c.kind)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** A short "(2026-01-01 to 2026-06-30)" when the model gave a range. */
function rangeText(input: Record<string, unknown> | undefined): string {
  const from = typeof input?.from === "string" ? input.from : undefined;
  const to = typeof input?.to === "string" ? input.to : undefined;
  if (!from && !to) return "";
  return ` (${from ?? "first sale"} to ${to ?? "today"})`;
}

function SalesChart() {
  const { app, toolInput, toolResult, connectError } = useHostApp("SalesChart");
  // The view on screen: first the model's call, then each switch-button call.
  const [shown, setShown] = useState<ToolResultView>();
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string>();

  // A new result from the model's own call replaces whatever was shown.
  useEffect(() => {
    if (toolResult) {
      setShown(toolResult);
      setSwitchError(undefined);
    }
  }, [toolResult]);

  if (connectError) return <p className="sub">{connectError}</p>;
  if (!shown) return <p className="sub">Loading sales…</p>;
  if (shown.isError) {
    return (
      <p className="error" role="alert">
        Error: {shown.text || "get_sales_summary failed."}
      </p>
    );
  }

  const parsed = SummarySchema.safeParse(shown.structuredContent);
  // Unexpected shape: show the tool's own text rather than a broken chart.
  if (!parsed.success) return <p>{shown.text}</p>;
  const data: Summary = parsed.data;

  async function switchTo(by: By) {
    if (!app) return;
    setSwitching(true);
    setSwitchError(undefined);
    // The same date range the model asked for. limit only for product and
    // customer: get_sales_summary refuses limit with by = month.
    const args: Record<string, unknown> = { by };
    if (toolInput?.from !== undefined) args.from = toolInput.from;
    if (toolInput?.to !== undefined) args.to = toolInput.to;
    if (by !== "month" && toolInput?.limit !== undefined) args.limit = toolInput.limit;
    try {
      const result = toResultView(await app.callServerTool({ name: "get_sales_summary", arguments: args }));
      if (result.isError) setSwitchError(result.text || "get_sales_summary failed.");
      else setShown(result);
    } catch {
      setSwitchError("The AI app could not reach the server.");
    } finally {
      setSwitching(false);
    }
  }

  const title = `${TITLES[data.by]}${rangeText(toolInput)}`;
  const points = toPoints(data);
  const empty = data.totals.orders === 0 || points.length === 0;

  return (
    <>
      <div className="switch" role="group" aria-label="Group the sales by">
        {SUMMARY_BY.map((by) => {
          const current = by === data.by;
          return (
            <button
              key={by}
              type="button"
              aria-pressed={current}
              disabled={switching || !app || current}
              onClick={() => void switchTo(by)}
            >
              {BUTTON_LABELS[by]}
              {current ? " (shown)" : ""}
            </button>
          );
        })}
        {switching && <span className="sub">Loading…</span>}
      </div>
      {switchError !== undefined && (
        <p className="error" role="alert">
          Couldn't switch the chart: {switchError}
        </p>
      )}
      <h2>{title}</h2>
      {empty ? (
        <p>No sales in this range.</p>
      ) : (
        <>
          <p className="sub">
            {data.totals.orders} order{data.totals.orders === 1 ? "" : "s"} · total revenue {money.format(data.totals.revenue)}
          </p>
          {data.by === "month" ? <MonthBars points={points} title={title} /> : <RankedBars points={points} title={title} />}
          <DataTable data={data} title={title} />
        </>
      )}
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <SalesChart />
    </StrictMode>,
  );
}
