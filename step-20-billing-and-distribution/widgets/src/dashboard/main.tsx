/**
 * Step 19: the Dashboard widget, shown with show_sales_dashboard,
 * compare_periods and get_sales_forecast results (DASHBOARD.md).
 *
 * - "Approved parts" (book lesson 20.10): the server sends a list of blocks
 *   from src/dashboard-schema.ts; this page draws each one with the widget
 *   library (widgets/src/lib/). A block that doesn't match the schema is shown
 *   as a short text line, never guessed at and never as HTML.
 * - Who a click acts as (lesson 20.4): the period buttons ask the HOST to call
 *   show_sales_dashboard again (callServerTool). The server takes the company
 *   from the token, never from this page; the arguments hold no company.
 * - What the model knows (lesson 20.8): after a switch, the page tells the host
 *   the new period and its headline numbers (updateModelContext), so the
 *   model's next answer is about what the user now sees.
 * - Every value is rendered by React as TEXT (lesson 20.7).
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import "../lib/theme.css";
import { toResultView, useHostApp, type ToolResultView } from "../shared/host.ts";
import { Blocks } from "../lib/BlockView.tsx";
import { formatValue } from "../lib/format.ts";

/** The outer shape only; each block is checked on its own by <Blocks>. */
const DashboardView = z.object({
  view: z.enum(["dashboard", "comparison", "forecast"]),
  title: z.string(),
  period: z.object({ name: z.string(), label: z.string(), from: z.string(), to: z.string() }).nullable(),
  currency: z.string(),
  blocks: z.array(z.unknown()),
});
type DashboardData = z.infer<typeof DashboardView>;

/** The periods a user can switch to with one click (show_sales_dashboard's named periods). */
const PERIODS = [
  { name: "this_month", label: "This month" },
  { name: "last_month", label: "Last month" },
  { name: "this_quarter", label: "This quarter" },
  { name: "last_quarter", label: "Last quarter" },
  { name: "this_year", label: "This year" },
] as const;

/** One line for the model: the period now on screen and its headline numbers. */
function contextFor(data: DashboardData): string {
  const kpis = data.blocks.filter(
    (b): b is { type: "kpi"; title: string; value: number; format: "money" | "count" } =>
      typeof b === "object" && b !== null && (b as { type?: unknown }).type === "kpi",
  );
  const numbers = kpis.map((k) => `${k.title}: ${formatValue(k.value, k.format, k.format === "money" ? data.currency : undefined)}`).join("; ");
  const period = data.period ? `${data.period.label} (${data.period.from} to ${data.period.to})` : "no single period";
  return `The user switched the Stockroom dashboard to ${period}. It now shows: ${numbers || "no headline numbers"}. Answer follow-up questions about this period.`;
}

function Dashboard() {
  const { app, toolInput, toolResult, connectError } = useHostApp("Dashboard");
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
  if (!shown) return <p className="sub">Loading the dashboard…</p>;
  if (shown.isError) {
    return (
      <p className="error" role="alert">
        Error: {shown.text || "The dashboard could not be loaded."}
      </p>
    );
  }
  const parsed = DashboardView.safeParse(shown.structuredContent);
  // Unexpected shape: show the tool's own text rather than a broken screen.
  if (!parsed.success) return <p>{shown.text}</p>;
  const data = parsed.data;

  async function switchTo(period: string) {
    if (!app) return;
    setSwitching(true);
    setSwitchError(undefined);
    // The same sections the model chose; only the period changes. No company, ever.
    const args: Record<string, unknown> = { period };
    if (Array.isArray(toolInput?.sections)) args.sections = toolInput.sections;
    try {
      const result = toResultView(await app.callServerTool({ name: "show_sales_dashboard", arguments: args }));
      if (result.isError) {
        setSwitchError(result.text || "show_sales_dashboard failed.");
        return;
      }
      setShown(result);
      const next = DashboardView.safeParse(result.structuredContent);
      if (next.success) {
        // Best effort: a host without model context still shows the new screen.
        await app.updateModelContext({ content: [{ type: "text", text: contextFor(next.data) }] }).catch(() => undefined);
      }
    } catch {
      setSwitchError("The AI app could not reach the server.");
    } finally {
      setSwitching(false);
    }
  }

  return (
    <>
      <h1>{data.title}</h1>
      {data.period && (
        <p className="sub">
          {data.period.label} · {data.period.from} to {data.period.to} (UTC) · amounts in {data.currency}
        </p>
      )}
      {data.view === "dashboard" && (
        <div className="switch" role="group" aria-label="Show another period">
          {PERIODS.map((p) => {
            const current = data.period?.name === p.name;
            return (
              <button key={p.name} type="button" aria-pressed={current} disabled={switching || !app || current} onClick={() => void switchTo(p.name)}>
                {p.label}
                {current ? " (shown)" : ""}
              </button>
            );
          })}
          {switching && <span className="sub">Loading…</span>}
        </div>
      )}
      {switchError !== undefined && (
        <p className="error" role="alert">
          Couldn't switch the period: {switchError}
        </p>
      )}
      <Blocks blocks={data.blocks} currency={data.currency} />
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Dashboard />
    </StrictMode>,
  );
}
