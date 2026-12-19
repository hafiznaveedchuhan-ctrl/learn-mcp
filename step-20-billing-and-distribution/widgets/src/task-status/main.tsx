/**
 * Step 14: the TaskStatus widget, shown with get_report_status and with
 * generate_sales_report's plain answer (README prompt 5): progress while a
 * sales report is being built, then the finished report.
 *
 * - The data comes ONLY from tool results: both tools ran as the signed-in
 *   user's company (forTenant), so this page shows nothing else.
 * - While the report is still being built it asks the HOST to call
 *   get_report_status again every few seconds (callServerTool), so each check
 *   is verified on the server like any other call: company from the token,
 *   membership re-checked. The page never holds a token. It stops when the
 *   report is finished or after 10 minutes.
 * - Every value is rendered by React as TEXT, never as HTML, and every state is
 *   said in words, never by colour alone.
 */
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import { displayText, toResultView, useHostApp, type ToolResultView } from "../shared/host.ts";
import "./task-status.css";

/** get_report_status' structuredContent (src/server.ts outputSchema), checked before use. */
const ReportSchema = z.object({
  orders: z.number(),
  revenue: z.number(),
  by_month: z.array(z.object({ month: z.string(), orders: z.number(), revenue: z.number() })),
  top_products: z.array(z.object({ product: z.string(), units: z.number(), revenue: z.number() })),
  top_customers: z.array(z.object({ customer: z.string(), orders: z.number(), spend: z.number() })),
});
const StatusSchema = z.object({
  run_id: z.string(),
  period_from: z.string(),
  period_to: z.string(),
  stage: z.string(),
  pages_read: z.number(),
  estimated_pages: z.number().nullable(),
  status_message: z.string().nullable(),
  error: z.string().nullable(),
  refused_reason: z.string().nullable(),
  report: ReportSchema.nullable(),
});
type Status = z.infer<typeof StatusSchema>;

/** generate_sales_report's plain answer: only the run id, so the widget asks for the status itself. */
const StartedSchema = z.object({ run_id: z.string() });

const POLL_MS = 5000;
const POLL_LIMIT_MS = 10 * 60 * 1000;
/** Stages that will still change by themselves (awaiting_confirmation waits for the user). */
const MOVING = new Set(["reading", "awaiting_confirmation"]);

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STAGE_WORDS: Record<string, string> = {
  reading: "Building the report",
  awaiting_confirmation: "Waiting for your confirmation",
  awaiting_approval: "Report ready · waiting for an admin's approval",
  published: "Report ready · published",
  refused: "Not published",
  expired: "Not published · nobody approved it in time",
  cancelled: "Cancelled",
};

function TaskStatus() {
  const { app, toolResult, connectError } = useHostApp("TaskStatus");
  const [shown, setShown] = useState<ToolResultView>();
  const [pollError, setPollError] = useState<string>();
  const startedAt = useRef(Date.now());

  // A new result from the model's own call replaces whatever was shown.
  useEffect(() => {
    if (toolResult) {
      setShown(toolResult);
      setPollError(undefined);
      startedAt.current = Date.now();
    }
  }, [toolResult]);

  const status = shown && !shown.isError ? StatusSchema.safeParse(shown.structuredContent) : undefined;
  const started = shown && !shown.isError && !status?.success ? StartedSchema.safeParse(shown.structuredContent) : undefined;
  const runId = status?.success ? status.data.run_id : started?.success ? started.data.run_id : undefined;
  const moving = status?.success ? MOVING.has(status.data.stage) : started?.success === true;

  // Re-check through the host while the report is still moving.
  useEffect(() => {
    if (!app || !runId || !moving) return;
    if (Date.now() - startedAt.current > POLL_LIMIT_MS) return;
    const timer = setTimeout(
      async () => {
        try {
          const result = toResultView(await app.callServerTool({ name: "get_report_status", arguments: { run_id: runId } }));
          if (result.isError) setPollError(result.text || "get_report_status failed.");
          else {
            setPollError(undefined);
            setShown(result);
          }
        } catch {
          setPollError("The AI app could not reach the server.");
        }
      },
      started?.success ? 0 : POLL_MS,
    );
    return () => clearTimeout(timer);
  }, [app, runId, moving, shown, started?.success]);

  if (connectError) return <p className="sub">{connectError}</p>;
  if (!shown) return <p className="sub">Starting the report…</p>;
  if (shown.isError) {
    return (
      <p className="error" role="alert">
        Error: {shown.text || "The report tool failed."}
      </p>
    );
  }
  if (!status?.success) {
    return <p className="sub">{started?.success ? "Report started · checking its progress…" : shown.text}</p>;
  }
  return <StatusCard status={status.data} pollError={pollError} stopped={moving && Date.now() - startedAt.current > POLL_LIMIT_MS} />;
}

function StatusCard({ status, pollError, stopped }: { status: Status; pollError?: string; stopped: boolean }) {
  const period = status.period_from === status.period_to ? status.period_from : `${status.period_from} to ${status.period_to}`;
  const total = status.estimated_pages ?? 0;
  const done = status.report ? total || status.pages_read : status.pages_read;
  return (
    <section aria-live="polite">
      <h1>Sales report · {period}</h1>
      <p>
        <strong>{STAGE_WORDS[status.stage] ?? status.stage}</strong>
        {status.status_message && MOVING.has(status.stage) ? <span className="sub"> · {status.status_message}</span> : null}
      </p>
      {status.stage === "reading" && total > 0 && (
        <p>
          <progress max={total} value={Math.min(done, total)} aria-label="Pages of orders read" /> {Math.min(done, total)} of {total}{" "}
          page(s)
        </p>
      )}
      {status.stage === "awaiting_confirmation" && <p className="sub">Answer the confirmation in the chat to build or cancel it.</p>}
      {status.refused_reason && <p>Reason: {status.refused_reason}</p>}
      {status.error && (
        <p className="error" role="alert">
          Error: {status.error}
        </p>
      )}
      {pollError && (
        <p className="error" role="alert">
          Couldn't check again: {pollError}
        </p>
      )}
      {stopped && <p className="sub">Stopped checking after 10 minutes. Ask for the report's status to see it again.</p>}
      {status.report && <ReportView report={status.report} />}
    </section>
  );
}

function ReportView({ report }: { report: z.infer<typeof ReportSchema> }) {
  return (
    <>
      <p className="totals">
        {report.orders} orders · revenue {money.format(report.revenue)}
      </p>
      <div className="grid">
        <table>
          <caption>By month</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col" className="num">
                Orders
              </th>
              <th scope="col" className="num">
                Revenue
              </th>
            </tr>
          </thead>
          <tbody>
            {report.by_month.map((m) => (
              <tr key={m.month}>
                <td>{m.month}</td>
                <td className="num">{m.orders}</td>
                <td className="num">{money.format(m.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div>
          <table>
            <caption>Top products</caption>
            <tbody>
              {report.top_products.slice(0, 5).map((p, i) => (
                <tr key={`${p.product}-${i}`}>
                  <td>{displayText(p.product)}</td>
                  <td className="num">{money.format(p.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table>
            <caption>Top customers</caption>
            <tbody>
              {report.top_customers.slice(0, 5).map((c, i) => (
                <tr key={`${c.customer}-${i}`}>
                  <td>{displayText(c.customer)}</td>
                  <td className="num">{money.format(c.spend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <TaskStatus />
    </StrictMode>,
  );
}
