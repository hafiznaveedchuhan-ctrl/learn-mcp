/**
 * Step 06, Phase C: create_order, end to end through /mcp with real OAuth
 * tokens, writing as the connector role behind Hyperdrive.
 *
 * Each test gets its own company with the hand-worked fixtures
 * (test/sales-fixtures.ts): products Rice (price 100) and Tea (price 60);
 * customers <slug>.alpha / .beta / .gamma @shop.example; orders K-0001..K-0004.
 * The K- numbers don't match SO-<year>-<NNNN>, so a new company's first
 * created order is SO-<year>-0001.
 */
import { describe, expect, it } from "vitest";
import { callTool, mcpRequest, type ToolResult } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";
// Phase D: owner checks act AS the company (row-level security is forced; without
// it, "UPDATE products SET price" below would quietly change 0 rows).
import { withOwnerTenant } from "./owner-db";
import { insertKnownCompany } from "./sales-fixtures";

interface Created {
  order_number: string;
  order_date: string;
  customer: string;
  lines: Array<{ product: string; quantity: number; unit_price: number; line_total: number }>;
  total: number;
}

/** A new user whose personal company holds the fixtures. `label` prefixes names and emails. */
async function companyWithData(name: string, label = ""): Promise<Connection> {
  const conn = await connectNewUser(name);
  await insertKnownCompany(conn.orgId, label);
  return conn;
}

async function created(token: string, args: Record<string, unknown>): Promise<Created> {
  const res = await callTool(token, "create_order", args);
  expect(res.result?.isError, JSON.stringify(res.result)).not.toBe(true);
  return res.result!.structuredContent as unknown as Created;
}

function isRefused(res: { result?: ToolResult; error?: unknown }): boolean {
  return res.result?.isError === true || res.error !== undefined;
}

/** Row counts for one company, read as the owner. */
async function counts(orgId: string): Promise<{ orders: number; items: number }> {
  return withOwnerTenant(orgId, async (c) => {
    const { rows } = await c.query<{ orders: number; items: number }>(
      `SELECT (SELECT count(*)::int FROM public.orders WHERE org_id = $1) AS orders,
              (SELECT count(*)::int FROM public.order_items WHERE org_id = $1) AS items`,
      [orgId],
    );
    return rows[0]!;
  });
}

describe("create_order", () => {
  it("creates the order and its lines, copying each unit price from the catalog (worked by hand: 300 + 120 = 420)", async () => {
    const me = await companyWithData("Order Maker");
    const order = await created(me.token, {
      customer_email: "known.beta@shop.example",
      order_date: "2026-11-20",
      lines: [
        { product: "Rice", quantity: 3 },
        { product: "Tea", quantity: 2 },
      ],
    });
    expect(order).toEqual({
      order_number: "SO-2026-0001",
      order_date: "2026-11-20",
      customer: "«Beta Store»",
      lines: [
        { product: "«Rice»", quantity: 3, unit_price: 100, line_total: 300 },
        { product: "«Tea»", quantity: 2, unit_price: 60, line_total: 120 },
      ],
      total: 420,
    });

    // It is really in the database, for this company, with the copied prices.
    const stored = await withOwnerTenant(me.orgId, async (c) =>
      (
        await c.query<{ order_number: string; order_date: string; email: string; line_no: number; unit_price: string }>(
          `SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.email, i.line_no, i.unit_price::text AS unit_price
           FROM public.orders o
           JOIN public.customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
           JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
           WHERE o.org_id = $1 AND o.order_number = 'SO-2026-0001' ORDER BY i.line_no`,
          [me.orgId],
        )
      ).rows,
    );
    expect(stored).toEqual([
      { order_number: "SO-2026-0001", order_date: "2026-11-20", email: "known.beta@shop.example", line_no: 1, unit_price: "100.00" },
      { order_number: "SO-2026-0001", order_date: "2026-11-20", email: "known.beta@shop.example", line_no: 2, unit_price: "60.00" },
    ]);

    // The new order shows up in list_orders straight away.
    const listed = await callTool(me.token, "list_orders", { limit: 1 });
    expect(JSON.stringify(listed.result?.structuredContent)).toContain("SO-2026-0001");
  }, 60_000);

  it("keeps the price of each sale: a later catalog price change doesn't touch the old order, a new order uses the new price", async () => {
    const me = await companyWithData("Price Watcher");
    const first = await created(me.token, {
      customer_email: "known.alpha@shop.example",
      order_date: "2026-11-01",
      lines: [{ product: "Rice", quantity: 1 }],
    });
    expect(first.lines[0]!.unit_price).toBe(100);

    const changed = await withOwnerTenant(me.orgId, (c) =>
      c.query("UPDATE public.products SET price = 150 WHERE org_id = $1 AND name = 'Rice'", [me.orgId]),
    );
    expect(changed.rowCount).toBe(1);

    const second = await created(me.token, {
      customer_email: "known.alpha@shop.example",
      order_date: "2026-11-02",
      lines: [{ product: "Rice", quantity: 1 }],
    });
    expect(second.order_number).toBe("SO-2026-0002");
    expect(second.lines[0]!.unit_price).toBe(150);

    const { rows } = await withOwnerTenant(me.orgId, (c) =>
      c.query<{ order_number: string; unit_price: string }>(
        `SELECT o.order_number, i.unit_price::text AS unit_price
         FROM public.orders o JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
         WHERE o.org_id = $1 AND o.order_number LIKE 'SO-%' ORDER BY o.order_number`,
        [me.orgId],
      ),
    );
    expect(rows).toEqual([
      { order_number: "SO-2026-0001", unit_price: "100.00" },
      { order_number: "SO-2026-0002", unit_price: "150.00" },
    ]);
  }, 60_000);

  it("rolls back completely when a later line fails: no header, no lines, no order number used up", async () => {
    const me = await companyWithData("Rollback Check");
    const before = await counts(me.orgId);

    // Line 1 (Rice) is inserted, then line 2's product doesn't exist: the
    // header and line 1 must both disappear with the ROLLBACK.
    const res = await callTool(me.token, "create_order", {
      customer_email: "known.alpha@shop.example",
      order_date: "2026-11-03",
      lines: [
        { product: "Rice", quantity: 1 },
        { product: "Saffron 10g", quantity: 1 },
      ],
    });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toContain("Unknown product(s): «Saffron 10g»");
    expect(res.result?.content[0]?.text).toContain("No order was created");
    expect(await counts(me.orgId)).toEqual(before);

    // An unknown customer is refused the same way, with nothing saved.
    const noCustomer = await callTool(me.token, "create_order", {
      customer_email: "nobody@shop.example",
      lines: [{ product: "Rice", quantity: 1 }],
    });
    expect(noCustomer.result?.isError).toBe(true);
    expect(noCustomer.result?.content[0]?.text).toContain("No customer with the email «nobody@shop.example»");
    expect(await counts(me.orgId)).toEqual(before);

    // The failed attempts used up no number: the next real order is 0001.
    const ok = await created(me.token, {
      customer_email: "known.alpha@shop.example",
      order_date: "2026-11-03",
      lines: [{ product: "Rice", quantity: 1 }],
    });
    expect(ok.order_number).toBe("SO-2026-0001");
  }, 60_000);

  it("gives orders placed at the same moment different numbers (the per-company lock)", async () => {
    const me = await companyWithData("Busy Shop");
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        callTool(me.token, "create_order", {
          customer_email: "known.gamma@shop.example",
          order_date: "2026-11-10",
          lines: [{ product: "Tea", quantity: n }],
        }),
      ),
    );
    for (const res of results) expect(res.result?.isError, JSON.stringify(res.result)).not.toBe(true);
    const numbers = results.map((r) => (r.result!.structuredContent as unknown as Created).order_number).sort();
    expect(numbers).toEqual(["SO-2026-0001", "SO-2026-0002", "SO-2026-0003", "SO-2026-0004", "SO-2026-0005"]);
  }, 90_000);

  it("defaults order_date to today (UTC) and refuses a future date", async () => {
    const me = await companyWithData("Date Check");
    const today = new Date().toISOString().slice(0, 10);
    const order = await created(me.token, { customer_email: "known.alpha@shop.example", lines: [{ product: "Tea", quantity: 1 }] });
    expect(order.order_date).toBe(today);
    expect(order.order_number).toBe(`SO-${today.slice(0, 4)}-0001`);

    const future = await callTool(me.token, "create_order", {
      customer_email: "known.alpha@shop.example",
      order_date: "2099-01-01",
      lines: [{ product: "Tea", quantity: 1 }],
    });
    expect(future.result?.isError).toBe(true);
    expect(future.result?.content[0]?.text).toContain("in the future");
  }, 60_000);

  it("refuses invalid input before touching the database, with nothing saved", async () => {
    const me = await companyWithData("Validation");
    const before = await counts(me.orgId);
    const ok = { customer_email: "known.alpha@shop.example", order_date: "2026-11-05" };
    const line = { product: "Rice", quantity: 1 };
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["quantity 0", { ...ok, lines: [{ product: "Rice", quantity: 0 }] }],
      ["quantity 1.5", { ...ok, lines: [{ product: "Rice", quantity: 1.5 }] }],
      ["quantity 1001", { ...ok, lines: [{ product: "Rice", quantity: 1001 }] }],
      ["no lines", { ...ok, lines: [] }],
      ["21 lines", { ...ok, lines: Array.from({ length: 21 }, () => line) }],
      ["a bad email", { ...ok, customer_email: "not-an-email", lines: [line] }],
      ["an impossible date", { ...ok, order_date: "2026-02-30", lines: [line] }],
      ["a price on a line", { ...ok, lines: [{ product: "Rice", quantity: 1, unit_price: 1 }] }],
      ["a price on the order", { ...ok, price: 1, lines: [line] }],
      ["no customer_email", { order_date: "2026-11-05", lines: [line] }],
    ];
    for (const [what, args] of attempts) {
      expect(isRefused(await callTool(me.token, "create_order", args)), what).toBe(true);
    }

    const duplicate = await callTool(me.token, "create_order", {
      ...ok,
      lines: [
        { product: "Rice", quantity: 1 },
        { product: "rice", quantity: 2 },
      ],
    });
    expect(duplicate.result?.isError).toBe(true);
    expect(duplicate.result?.content[0]?.text).toContain("appears more than once");

    expect(await counts(me.orgId)).toEqual(before);
  }, 60_000);

  it("has the write annotations: readOnly false, destructive false, idempotent false, openWorld false", async () => {
    const me = await connectNewUser("Annotations");
    const res = await mcpRequest<{ tools: Array<{ name: string; annotations?: Record<string, boolean> }> }>(me.token, "tools/list", {});
    const tool = res.result?.tools.find((t) => t.name === "create_order");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });
});

describe("create_order tenant isolation", () => {
  it("Ben can't order Rosa's product or for Rosa's customer: the same 'unknown' answer as a missing one, and Rosa's data is untouched", async () => {
    const rosa = await companyWithData("Rosa Orders", "RosaOnly");
    const ben = await companyWithData("Ben Orders", "BenOnly");
    const rosaBefore = await counts(rosa.orgId);
    const benBefore = await counts(ben.orgId);

    const order = (customer_email: string, product: string) =>
      callTool(ben.token, "create_order", { customer_email, order_date: "2026-11-12", lines: [{ product, quantity: 1 }] });

    // Rosa's product with Ben's customer, versus a product nobody has.
    const rosasProduct = await order("benonly.alpha@shop.example", "RosaOnly Rice");
    const noOnesProduct = await order("benonly.alpha@shop.example", "NoSuch Rice!");
    expect(rosasProduct.result?.isError).toBe(true);
    expect(rosasProduct.result?.content[0]?.text?.replace("RosaOnly Rice", "X")).toBe(
      noOnesProduct.result?.content[0]?.text?.replace("NoSuch Rice!", "X"),
    );

    // Rosa's customer with Ben's product, versus an email nobody has.
    const rosasCustomer = await order("rosaonly.alpha@shop.example", "BenOnly Rice");
    const noOnesCustomer = await order("nobody.at.all@shop.example", "BenOnly Rice");
    expect(rosasCustomer.result?.isError).toBe(true);
    expect(rosasCustomer.result?.content[0]?.text?.replace("rosaonly.alpha@shop.example", "X")).toBe(
      noOnesCustomer.result?.content[0]?.text?.replace("nobody.at.all@shop.example", "X"),
    );

    expect(await counts(rosa.orgId)).toEqual(rosaBefore);
    expect(await counts(ben.orgId)).toEqual(benBefore);

    // Control: with his own customer and product, Ben's order works and lands in HIS company only.
    const mine = await created(ben.token, {
      customer_email: "benonly.alpha@shop.example",
      order_date: "2026-11-12",
      lines: [{ product: "BenOnly Rice", quantity: 1 }],
    });
    expect(mine.order_number).toBe("SO-2026-0001");
    expect(await counts(ben.orgId)).toEqual({ orders: benBefore.orders + 1, items: benBefore.items + 1 });
    expect(await counts(rosa.orgId)).toEqual(rosaBefore);
    // Phase D measured 69 s for this test (two sign-ups, five calls, ten owner checks).
  }, 180_000);
});
