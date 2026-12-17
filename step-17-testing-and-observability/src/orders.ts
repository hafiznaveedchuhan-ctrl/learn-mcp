import { QUERIES } from "./queries";
import type { TenantDb } from "./tenant";
import { asUserData } from "./user-data";

/**
 * create_order's database work: one order and all its lines in ONE
 * transaction (forTenant's), for ONE company (db.orgId, from the verified token).
 *
 *   BEGIN + set the company                (forTenant)
 *   lock this company's order numbers (an advisory lock that ends with the transaction)
 *   next number  SO-<year>-<NNNN>
 *   insert the order header      (only if the email is this company's customer)
 *   insert each line             (only if the product is in this company's catalog;
 *                                 unit_price copied from products.price right now)
 *   COMMIT, or ROLLBACK on ANY failure (forTenant), so a header never survives without its lines
 */

export interface NewOrder {
  customerEmail: string;
  /** YYYY-MM-DD, already checked: a real date, not in the future (UTC). */
  orderDate: string;
  lines: Array<{ product: string; quantity: number }>;
  /** Step 11: the draft this order is saved from (Neon 0013), or none for create_order. */
  sourceDraftId?: string;
  /** Step 12: the import row this order is saved from (Neon 0014), or none. */
  sourceImport?: { importId: string; rowNo: number };
}

export interface CreatedOrder {
  order_number: string;
  order_date: string;
  customer: string;
  lines: Array<{ product: string; quantity: number; unit_price: number; line_total: number }>;
  total: number;
}

/**
 * A mistake the model can fix (an unknown customer or product). The message is
 * the SAME whether the thing doesn't exist or belongs to another company, so a
 * caller can't learn what other companies have (book lesson 19.10).
 */
export class OrderInputError extends Error {}

/** How many customers and products the order form lists at most (keeps the tool result small). */
export const ORDER_FORM_LIMIT = 200;

export interface OrderFormChoices {
  customers: Array<{ customer: string; email: string; city: string }>;
  products: Array<{ product: string; price: number }>;
  /** True when a list had more than ORDER_FORM_LIMIT rows and was cut. */
  truncated: boolean;
}

/**
 * The order form's drop-down choices for ONE company (db.orgId, from the
 * verified token). Names, emails and cities are user-typed text, so they are
 * wrapped «like this» for the model, as in every other tool result.
 * Fetches one extra row per list to learn whether it was cut.
 */
export async function orderFormChoices(db: TenantDb): Promise<OrderFormChoices> {
  const customers = await db.query<{ customer: string; email: string; city: string | null }>(QUERIES.orderFormCustomers, [
    db.orgId,
    ORDER_FORM_LIMIT + 1,
  ]);
  const products = await db.query<{ product: string; price: number }>(QUERIES.orderFormProducts, [db.orgId, ORDER_FORM_LIMIT + 1]);
  return {
    customers: customers.slice(0, ORDER_FORM_LIMIT).map((c) => ({
      customer: asUserData(c.customer),
      email: asUserData(c.email),
      city: asUserData(c.city ?? ""),
    })),
    products: products.slice(0, ORDER_FORM_LIMIT).map((p) => ({ product: asUserData(p.product), price: Number(p.price) })),
    truncated: customers.length > ORDER_FORM_LIMIT || products.length > ORDER_FORM_LIMIT,
  };
}

/** Today's date in UTC, YYYY-MM-DD: the default order date. */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Runs inside forTenant() (src/tenant.ts), which owns the transaction: it
 * COMMITs when this returns and ROLLs BACK when this throws. So throwing
 * OrderInputError after the header is inserted removes the header and every
 * line before it: nothing half-done is ever saved.
 */
export async function createOrder(db: TenantDb, order: NewOrder): Promise<CreatedOrder> {
  const orgId = db.orgId;
  await db.query(QUERIES.lockCompanyOrders, [orgId]);
  const year = order.orderDate.slice(0, 4);
  const numbered = await db.query<{ order_number: string }>(QUERIES.nextOrderNumber, [orgId, year]);
  const orderNumber = numbered[0]!.order_number;

  const header = await db.query<{ order_id: string; customer: string }>(QUERIES.insertOrder, [
    orgId,
    orderNumber,
    order.orderDate,
    order.customerEmail,
    order.sourceDraftId ?? null,
    order.sourceImport?.importId ?? null,
    order.sourceImport?.rowNo ?? null,
  ]);
  if (header.length === 0) {
    throw new OrderInputError(
      `No customer with the email ${asUserData(order.customerEmail)} in your company. Check the email ` +
        "(compare_designs with comparison customer_cities lists your customers' emails). No order was created.",
    );
  }
  const { order_id: orderId, customer } = header[0]!;

  const created: CreatedOrder["lines"] = [];
  const unknown: string[] = [];
  for (const [index, line] of order.lines.entries()) {
    const rows = await db.query<{ unit_price: number; line_total: number }>(QUERIES.insertOrderItem, [
      orgId,
      orderId,
      index + 1,
      line.product,
      line.quantity,
    ]);
    if (rows.length === 0) unknown.push(line.product);
    else created.push({ product: asUserData(line.product), quantity: line.quantity, ...rows[0]! });
  }
  if (unknown.length > 0) {
    // The header (and any lines before) are already inserted: forTenant's
    // ROLLBACK removes them when this throws.
    throw new OrderInputError(
      `Unknown product(s): ${unknown.map(asUserData).join(", ")}. Use the exact product names from your catalog ` +
        "(get_sales_summary with by = product lists them). No order was created.",
    );
  }

  const total = Math.round(created.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
  return { order_number: orderNumber, order_date: order.orderDate, customer: asUserData(customer), lines: created, total };
}

/** What submit_draft gets back: the order, and whether this call created it. */
export interface DraftOrderResult {
  order: CreatedOrder;
  /** True when this draft had already been saved (a retry): no new order was made. */
  alreadyCreated: boolean;
}

/**
 * Step 11, submit_draft: saves a draft as an order AT MOST ONCE.
 *
 * Runs inside forTenant() like createOrder. It takes the company's order lock
 * first, then looks for an order already saved from this draft (0013). Found:
 * that order is returned and nothing is written. So a retry after a failure
 * between "order committed" and "draft cleared", or two submits at the same
 * moment, never make a second order. Not found: createOrder runs as usual (it
 * takes the same lock again; a transaction may hold it twice) and stores the
 * draft id with the order. The unique index in 0013 is the last guard.
 */
export async function createOrderFromDraft(db: TenantDb, order: Omit<NewOrder, "sourceDraftId">, draftId: string): Promise<DraftOrderResult> {
  await db.query(QUERIES.lockCompanyOrders, [db.orgId]);
  const found = await db.query<{ order_id: string; order_number: string; order_date: string; customer: string }>(QUERIES.orderByDraft, [
    db.orgId,
    draftId,
  ]);
  if (found.length > 0) {
    const head = found[0]!;
    const lines = await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(QUERIES.orderLines, [
      db.orgId,
      head.order_id,
    ]);
    const shown = lines.map((l) => ({ product: asUserData(l.product), quantity: Number(l.quantity), unit_price: l.unit_price, line_total: l.line_total }));
    const total = Math.round(shown.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
    return {
      order: { order_number: head.order_number, order_date: head.order_date, customer: asUserData(head.customer), lines: shown, total },
      alreadyCreated: true,
    };
  }
  return { order: await createOrder(db, { ...order, sourceDraftId: draftId }), alreadyCreated: false };
}

/**
 * Step 12, the bulk import consumer: saves ONE import row as an order AT MOST
 * ONCE. A queue delivers at least once, so the same row can arrive again (a
 * retry, or a redelivery after the consumer crashed between COMMIT and ack).
 *
 * Runs inside forTenant() like createOrder. It takes the company's order lock
 * first, then looks for an order already saved from this row (0014). Found: it
 * returns that order number and writes nothing. Not found: createOrder runs as
 * usual and stores the import id and row number with the order. The unique
 * index in 0014 is the last guard.
 */
export async function createOrderFromImportRow(
  db: TenantDb,
  order: Omit<NewOrder, "sourceDraftId" | "sourceImport">,
  importId: string,
  rowNo: number,
): Promise<{ orderNumber: string; alreadyCreated: boolean }> {
  await db.query(QUERIES.lockCompanyOrders, [db.orgId]);
  const found = await db.query<{ order_number: string }>(QUERIES.orderByImportRow, [db.orgId, importId, rowNo]);
  if (found.length > 0) return { orderNumber: found[0]!.order_number, alreadyCreated: true };
  const created = await createOrder(db, { ...order, sourceImport: { importId, rowNo } });
  return { orderNumber: created.order_number, alreadyCreated: false };
}
