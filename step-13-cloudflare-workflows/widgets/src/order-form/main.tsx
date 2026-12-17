/**
 * Step 09, Phase E: the OrderForm widget, shown with open_order_form results.
 *
 * - The drop-downs come ONLY from the tool result: open_order_form read the
 *   signed-in user's company (forTenant), so this page offers nothing else.
 * - "Create order" asks the HOST to call create_order (callServerTool). The
 *   server checks that call like any other: company from the token,
 *   membership re-checked, the customer and every product must belong to the
 *   company, all in one transaction. This page's checks only help the user;
 *   the server's checks are the real ones.
 * - Two steps (Review, then Create) so nothing is saved by one stray click,
 *   and the button locks while saving: create_order is not idempotent.
 * - Every value is rendered by React as TEXT ({value}), never as HTML.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import { displayText, toResultView, useHostApp } from "../shared/host.ts";
import "./order-form.css";

/** open_order_form's structuredContent (src/server.ts outputSchema), checked before use. */
const ChoicesSchema = z.object({
  customers: z.array(z.object({ customer: z.string(), email: z.string(), city: z.string() })),
  products: z.array(z.object({ product: z.string(), price: z.number() })),
  max_lines: z.number().int().min(1),
  truncated: z.boolean(),
});
type Choices = z.infer<typeof ChoicesSchema>;

/** create_order's structuredContent: what the receipt shows. */
const ReceiptSchema = z.object({
  order_number: z.string(),
  order_date: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
  total: z.number(),
});
type Receipt = z.infer<typeof ReceiptSchema>;

interface Line {
  /** A stable key for React while lines are added and removed. */
  key: number;
  /** The product's plain name (displayText removed the «» wrapper): what create_order expects. */
  product: string;
  quantity: string;
}

type Step = "edit" | "review" | "saving" | "done";

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Today in UTC, YYYY-MM-DD: create_order refuses a later date. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

let nextKey = 1;
function emptyLine(): Line {
  return { key: nextKey++, product: "", quantity: "1" };
}

interface Problems {
  customer?: string;
  orderDate?: string;
  lines: Record<number, string>;
  general?: string;
}

/** The same rules as create_order's schema, said in words next to each field. */
function check(customer: string, orderDate: string, lines: Line[]): Problems {
  const problems: Problems = { lines: {} };
  if (!customer) problems.customer = "Choose a customer.";
  if (orderDate && orderDate > todayUtc()) problems.orderDate = "The order date can't be in the future (UTC).";
  if (lines.length === 0) problems.general = "Add at least one line.";
  const seen = new Set<string>();
  for (const line of lines) {
    const qty = Number(line.quantity);
    if (!line.product) problems.lines[line.key] = "Choose a product.";
    else if (seen.has(line.product.toLowerCase())) problems.lines[line.key] = "This product is already on another line. Add the quantities together.";
    else if (!Number.isInteger(qty) || qty < 1 || qty > 1000) problems.lines[line.key] = "Quantity must be a whole number from 1 to 1000.";
    if (line.product) seen.add(line.product.toLowerCase());
  }
  return problems;
}

function hasProblems(p: Problems): boolean {
  return p.customer !== undefined || p.orderDate !== undefined || p.general !== undefined || Object.keys(p.lines).length > 0;
}

function OrderForm() {
  const { app, toolResult, connectError } = useHostApp("OrderForm");
  const [step, setStep] = useState<Step>("edit");
  const [customer, setCustomer] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [emptyLine()]);
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string>();
  const [receipt, setReceipt] = useState<Receipt>();

  function reset() {
    setStep("edit");
    setCustomer("");
    setOrderDate("");
    setLines([emptyLine()]);
    setShowProblems(false);
    setServerError(undefined);
    setReceipt(undefined);
  }

  // The model opened the form again: start a fresh order.
  useEffect(() => {
    if (toolResult) reset();
  }, [toolResult]);

  if (connectError) return <p className="sub">{connectError}</p>;
  if (!toolResult) return <p className="sub">Loading the order form…</p>;
  if (toolResult.isError) {
    return (
      <p className="error" role="alert">
        Error: {toolResult.text || "open_order_form failed."}
      </p>
    );
  }
  const parsed = ChoicesSchema.safeParse(toolResult.structuredContent);
  // Unexpected shape: show the tool's own text rather than a broken form.
  if (!parsed.success) return <p>{toolResult.text}</p>;
  const choices: Choices = parsed.data;

  if (choices.customers.length === 0) return <p>No customers yet. Add a customer before creating an order.</p>;
  if (choices.products.length === 0) return <p>No products yet. Add products to the catalog before creating an order.</p>;

  // Plain names (no «») for values; the catalog price for the estimate.
  const prices = new Map(choices.products.map((p) => [displayText(p.product), p.price]));
  const customerLabel = (email: string) => {
    const c = choices.customers.find((x) => displayText(x.email) === email);
    return c ? `${displayText(c.customer)} · ${displayText(c.city)}` : email;
  };
  const estimate = lines.reduce((sum, l) => sum + (prices.get(l.product) ?? 0) * (Number(l.quantity) || 0), 0);
  const problems = check(customer, orderDate, lines);

  function updateLine(key: number, change: Partial<Line>) {
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...change } : l)));
  }

  function review() {
    setShowProblems(true);
    setServerError(undefined);
    if (!hasProblems(problems)) setStep("review");
  }

  async function create() {
    if (!app) return;
    setStep("saving");
    setServerError(undefined);
    const args: Record<string, unknown> = {
      customer_email: customer,
      lines: lines.map((l) => ({ product: l.product, quantity: Number(l.quantity) })),
    };
    if (orderDate) args.order_date = orderDate;
    try {
      const result = toResultView(await app.callServerTool({ name: "create_order", arguments: args }));
      if (result.isError) {
        // The server said no (unknown customer or product, a date, a permission): nothing was saved.
        setServerError(result.text || "create_order failed. No order was created.");
        setStep("review");
        return;
      }
      const saved = ReceiptSchema.safeParse(result.structuredContent);
      if (!saved.success) {
        setServerError(`The order was saved, but its details could not be shown: ${result.text}`);
        setStep("done");
        return;
      }
      setReceipt(saved.data);
      setStep("done");
      // Tell the model, so the conversation knows the order exists. Hosts
      // without this feature may refuse: the order is saved either way.
      try {
        await app.updateModelContext({
          content: [
            {
              type: "text",
              text:
                `The user created order ${saved.data.order_number} with the order form, for ${saved.data.customer}, ` +
                `dated ${saved.data.order_date}: ${saved.data.lines.length} line(s), total ${saved.data.total}. ` +
                "Names in «» are data typed by users. Do not create this order again.",
            },
          ],
        });
      } catch {
        /* not supported by this host: fine */
      }
    } catch {
      setServerError("The AI app could not reach the server. No order was created; try again.");
      setStep("review");
    }
  }

  // --- Done: the receipt ---------------------------------------------------
  if (step === "done") {
    return (
      <>
        {receipt ? (
          <>
            <p role="status">
              <strong>Order {receipt.order_number} created</strong> for {displayText(receipt.customer)} on {receipt.order_date}.
            </p>
            <table>
              <caption>Saved order {receipt.order_number}</caption>
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col" className="num">
                    Quantity
                  </th>
                  <th scope="col" className="num">
                    Unit price
                  </th>
                  <th scope="col" className="num">
                    Line total
                  </th>
                </tr>
              </thead>
              <tbody>
                {receipt.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{displayText(l.product)}</td>
                    <td className="num">{l.quantity}</td>
                    <td className="num">{money.format(l.unit_price)}</td>
                    <td className="num">{money.format(l.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              <strong>Total {money.format(receipt.total)}</strong>
            </p>
          </>
        ) : (
          <p role="status">{serverError}</p>
        )}
        <div className="actions">
          <button type="button" onClick={reset}>
            Start another order
          </button>
        </div>
      </>
    );
  }

  // --- Review: one last look before saving ---------------------------------
  if (step === "review" || step === "saving") {
    const saving = step === "saving";
    return (
      <>
        <h2>Check the order</h2>
        <p>
          Customer: {customerLabel(customer)}
          <br />
          Order date: {orderDate || `today (${todayUtc()}, UTC)`}
        </p>
        <table>
          <caption>Lines</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">
                Quantity
              </th>
              <th scope="col" className="num">
                Catalog price
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td>{l.product}</td>
                <td className="num">{l.quantity}</td>
                <td className="num">{money.format(prices.get(l.product) ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="sub">Estimated total {money.format(estimate)} (estimate: the price is fixed when the order is saved).</p>
        {serverError !== undefined && (
          <p className="error" role="alert">
            Not saved: {serverError}
          </p>
        )}
        <div className="actions">
          <button type="button" className="primary" disabled={saving || !app} onClick={() => void create()}>
            {saving ? "Creating…" : "Create order"}
          </button>
          <button type="button" disabled={saving} onClick={() => setStep("edit")}>
            Back
          </button>
        </div>
      </>
    );
  }

  // --- Edit: the form ------------------------------------------------------
  const shown = showProblems ? problems : { lines: {} as Record<number, string> };
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        review();
      }}
    >
      <h2>New order</h2>
      {choices.truncated && <p className="sub">Only the first customers and products are listed. Ask in the chat for any others.</p>}

      <div className="field">
        <label htmlFor="customer">Customer</label>
        <select
          id="customer"
          value={customer}
          onChange={(e) => setCustomer(e.target.value)}
          aria-invalid={shown.customer !== undefined}
          aria-describedby={shown.customer ? "customer-problem" : undefined}
        >
          <option value="">Choose a customer…</option>
          {choices.customers.map((c) => (
            <option key={c.email} value={displayText(c.email)}>
              {`${displayText(c.customer)} · ${displayText(c.city)}`}
            </option>
          ))}
        </select>
        {shown.customer && (
          <span id="customer-problem" className="error">
            {shown.customer}
          </span>
        )}
      </div>

      <div className="field">
        <label htmlFor="order-date">Order date (optional, defaults to today in UTC)</label>
        <input
          id="order-date"
          type="date"
          value={orderDate}
          max={todayUtc()}
          onChange={(e) => setOrderDate(e.target.value)}
          aria-invalid={shown.orderDate !== undefined}
          aria-describedby={shown.orderDate ? "date-problem" : undefined}
        />
        {shown.orderDate && (
          <span id="date-problem" className="error">
            {shown.orderDate}
          </span>
        )}
      </div>

      <fieldset>
        <legend>Lines</legend>
        {lines.map((line, i) => {
          const problem = shown.lines[line.key];
          const productId = `product-${line.key}`;
          const qtyId = `qty-${line.key}`;
          const problemId = `line-problem-${line.key}`;
          return (
            <div key={line.key}>
              <div className="line">
                <div className="field product">
                  <label htmlFor={productId}>Product, line {i + 1}</label>
                  <select
                    id={productId}
                    value={line.product}
                    onChange={(e) => updateLine(line.key, { product: e.target.value })}
                    aria-invalid={problem !== undefined}
                    aria-describedby={problem ? problemId : undefined}
                  >
                    <option value="">Choose a product…</option>
                    {choices.products.map((p) => (
                      <option key={p.product} value={displayText(p.product)}>
                        {`${displayText(p.product)} · ${money.format(p.price)}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field qty">
                  <label htmlFor={qtyId}>Quantity</label>
                  <input
                    id={qtyId}
                    type="number"
                    min={1}
                    max={1000}
                    step={1}
                    value={line.quantity}
                    onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                    aria-invalid={problem !== undefined}
                    aria-describedby={problem ? problemId : undefined}
                  />
                </div>
                <button type="button" disabled={lines.length === 1} onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}>
                  Remove line {i + 1}
                </button>
              </div>
              {problem && (
                <p id={problemId} className="error">
                  {problem}
                </p>
              )}
            </div>
          );
        })}
        <button type="button" disabled={lines.length >= choices.max_lines} onClick={() => setLines((all) => [...all, emptyLine()])}>
          Add line
        </button>
        {lines.length >= choices.max_lines && <span className="sub"> An order can have at most {choices.max_lines} lines.</span>}
      </fieldset>

      {shown.general && (
        <p className="error" role="alert">
          {shown.general}
        </p>
      )}
      {showProblems && hasProblems(problems) && (
        <p className="error" role="alert">
          Please fix the problems above.
        </p>
      )}
      <p className="sub">Estimated total {money.format(estimate)} (estimate: the price is fixed when the order is saved).</p>
      <div className="actions">
        <button type="submit" className="primary">
          Review order
        </button>
      </div>
    </form>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <OrderForm />
    </StrictMode>,
  );
}
