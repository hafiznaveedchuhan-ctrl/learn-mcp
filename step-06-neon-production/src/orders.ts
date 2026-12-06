import { withDb } from "./db";
import { QUERIES } from "./queries";
import { asUserData } from "./user-data";

/**
 * create_order's database work: one order and all its lines in ONE
 * transaction, for ONE company (orgId, from the verified token).
 *
 *   BEGIN
 *   lock this company's order numbers (an advisory lock that ends with the transaction)
 *   next number  SO-<year>-<NNNN>
 *   insert the order header      (only if the email is this company's customer)
 *   insert each line             (only if the product is in this company's catalog;
 *                                 unit_price copied from products.price right now)
 *   COMMIT, or ROLLBACK on ANY failure, so a header never survives without its lines
 */

export interface NewOrder {
  customerEmail: string;
  /** YYYY-MM-DD, already checked: a real date, not in the future (UTC). */
  orderDate: string;
  lines: Array<{ product: string; quantity: number }>;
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

/** Today's date in UTC, YYYY-MM-DD: the default order date. */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function createOrder(orgId: string, order: NewOrder): Promise<CreatedOrder> {
  return withDb(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(QUERIES.lockCompanyOrders, [orgId]);
      const year = order.orderDate.slice(0, 4);
      const { rows: numbered } = await client.query<{ order_number: string }>(QUERIES.nextOrderNumber, [orgId, year]);
      const orderNumber = numbered[0]!.order_number;

      const { rows: header } = await client.query<{ order_id: string; customer: string }>(QUERIES.insertOrder, [
        orgId,
        orderNumber,
        order.orderDate,
        order.customerEmail,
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
        const { rows } = await client.query<{ unit_price: number; line_total: number }>(QUERIES.insertOrderItem, [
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
        // The header (and any lines before) are already inserted: the ROLLBACK
        // below removes them, so nothing half-done is ever saved.
        throw new OrderInputError(
          `Unknown product(s): ${unknown.map(asUserData).join(", ")}. Use the exact product names from your catalog ` +
            "(get_sales_summary with by = product lists them). No order was created.",
        );
      }

      await client.query("COMMIT");
      const total = Math.round(created.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
      return { order_number: orderNumber, order_date: order.orderDate, customer: asUserData(customer), lines: created, total };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}
