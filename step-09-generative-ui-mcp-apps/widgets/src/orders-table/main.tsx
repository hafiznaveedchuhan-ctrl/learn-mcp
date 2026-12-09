/**
 * Step 09, Phase C: the OrdersTable widget, shown with list_orders results
 * (README prompt 4).
 *
 * - The data comes ONLY from the tool result: list_orders ran as the
 *   signed-in user's company (forTenant), so this page shows nothing else.
 * - "Next page" asks the HOST to call list_orders again (callServerTool), so
 *   that call is checked on the server like any other: company from the
 *   token, membership re-checked. The page never holds a token.
 * - Every value is rendered by React as TEXT ({value}), never as HTML.
 * - Every state is said in words, never by colour alone.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import { displayText, toResultView, useHostApp, type ToolResultView } from "../shared/host.ts";
import "./orders-table.css";

/** list_orders' structuredContent (src/server.ts outputSchema), checked before use. */
const cell = z.union([z.string(), z.number(), z.null()]);
const OrdersPageSchema = z.object({
  orders: z.array(z.record(z.string(), cell)),
  page: z.object({ count: z.number(), page_total: z.number() }),
  next_cursor: z.string().nullable(),
});
type OrdersPage = z.infer<typeof OrdersPageSchema>;

/** The list_orders filters the widget may repeat when it asks for the next page. */
const FILTER_KEYS = ["from", "to", "customer", "product", "limit"] as const;

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatTotal(value: unknown): string {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? money.format(n) : displayText(value);
}

function OrdersTable() {
  const { app, toolInput, toolResult, connectError } = useHostApp("OrdersTable");
  // The page on screen: first the model's call, then each "Next page" call.
  const [shown, setShown] = useState<ToolResultView>();
  const [pageNumber, setPageNumber] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string>();

  // A new result from the model's own call replaces whatever was shown.
  useEffect(() => {
    if (toolResult) {
      setShown(toolResult);
      setPageNumber(1);
      setMoreError(undefined);
    }
  }, [toolResult]);

  if (connectError) return <p className="sub">{connectError}</p>;
  if (!shown) return <p className="sub">Loading orders…</p>;
  if (shown.isError) {
    return (
      <p className="error" role="alert">
        Error: {shown.text || "list_orders failed."}
      </p>
    );
  }

  const parsed = OrdersPageSchema.safeParse(shown.structuredContent);
  // Unexpected shape: show the tool's own text rather than a broken table.
  if (!parsed.success) return <p>{shown.text}</p>;
  const data: OrdersPage = parsed.data;

  async function loadNextPage(cursor: string) {
    if (!app) return;
    setLoadingMore(true);
    setMoreError(undefined);
    const args: Record<string, unknown> = { cursor };
    for (const key of FILTER_KEYS) if (toolInput?.[key] !== undefined) args[key] = toolInput[key];
    try {
      const result = toResultView(await app.callServerTool({ name: "list_orders", arguments: args }));
      if (result.isError) setMoreError(result.text || "list_orders failed.");
      else {
        setShown(result);
        setPageNumber((n) => n + 1);
      }
    } catch {
      setMoreError("The AI app could not reach the server.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (data.orders.length === 0) return <p>No orders match these filters.</p>;

  return (
    <>
      <table>
        <caption>Orders, newest first · page {pageNumber}</caption>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Date</th>
            <th scope="col">Customer</th>
            <th scope="col">City</th>
            <th scope="col" className="num">
              Lines
            </th>
            <th scope="col" className="num">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {data.orders.map((order, i) => (
            <tr key={`${displayText(order.order_number)}-${i}`}>
              <td>{displayText(order.order_number)}</td>
              <td>{displayText(order.order_date)}</td>
              <td>{displayText(order.customer)}</td>
              <td>{displayText(order.city)}</td>
              <td className="num">{displayText(order.lines)}</td>
              <td className="num">{formatTotal(order.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sub">
        {data.page.count} order{data.page.count === 1 ? "" : "s"} on this page · page total {money.format(data.page.page_total)}
      </p>
      {moreError !== undefined && (
        <p className="error" role="alert">
          Couldn't load the next page: {moreError}
        </p>
      )}
      {data.next_cursor !== null ? (
        <button type="button" disabled={loadingMore || !app} onClick={() => void loadNextPage(data.next_cursor!)}>
          {loadingMore ? "Loading…" : "Next page"}
        </button>
      ) : (
        <p className="sub">No more orders.</p>
      )}
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <OrdersTable />
    </StrictMode>,
  );
}
