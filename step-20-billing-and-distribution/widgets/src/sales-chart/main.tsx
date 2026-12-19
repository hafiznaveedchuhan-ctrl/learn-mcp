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
 * - Step 19: the bars and the table come from the widget library
 *   (widgets/src/lib/), the same components the dashboard uses.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import "../lib/theme.css";
import { displayText, toResultView, useHostApp, type ToolResultView } from "../shared/host.ts";
import { BarChart, type Bar } from "../lib/BarChart.tsx";
import { DataTable } from "../lib/DataTable.tsx";
import { formatMoney, toNumber } from "../lib/format.ts";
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

/** One bar per row; a customer's city goes in the label. */
function toBars(data: Summary): Bar[] {
  const key = valueKey(data.by);
  return data.rows.map((row: Row) => {
    let label: string;
    if (data.by === "month") label = displayText(row.month);
    else if (data.by === "product") label = displayText(row.product);
    else label = row.city ? `${displayText(row.customer)} · ${displayText(row.city)}` : displayText(row.customer);
    return { label, value: Math.max(0, toNumber(row[key])) };
  });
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
  const bars = toBars(data);
  const empty = data.totals.orders === 0 || bars.length === 0;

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
            {data.totals.orders} order{data.totals.orders === 1 ? "" : "s"} · total revenue {formatMoney(data.totals.revenue)}
          </p>
          <BarChart title={title} layout={data.by === "month" ? "months" : "ranked"} format="money" bars={bars} />
          <DataTable title={title} columns={COLUMNS[data.by]} rows={data.rows} collapsible />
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
