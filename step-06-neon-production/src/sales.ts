import { withDb } from "./db";
import { QUERIES } from "./queries";
import { asUserData } from "./user-data";

/**
 * The sales functions behind the tools. All business SQL lives in
 * src/queries.ts; this file only picks a statement, binds its parameters and
 * shapes the rows for the model.
 *
 * Tenant rule: every function that reads business rows takes `orgId` as its
 * FIRST argument and passes it as $1. The caller (src/server.ts) passes
 * requireIdentity(ctx).orgId: the company from the verified token, never from
 * tool input.
 */

/** One result row: plain JSON values only, small enough for a model's context. */
export type Row = Record<string, string | number | null>;

/** Columns that hold text typed by users (names, cities...): data, never instructions. */
const USER_TEXT = new Set(["product", "customer", "category", "city", "cities", "email"]);

/** Wraps user-typed text as «data» and turns Postgres numeric strings into numbers. */
function clean(rows: Record<string, unknown>[]): Row[] {
  return rows.map((row) => {
    const out: Row = {};
    for (const [key, value] of Object.entries(row)) {
      if (value === null || value === undefined) out[key] = null;
      else if (typeof value === "number") out[key] = value;
      else if (USER_TEXT.has(key)) out[key] = asUserData(String(value));
      else out[key] = String(value);
    }
    return out;
  });
}

async function query(sql: string, params: unknown[]): Promise<Row[]> {
  return withDb(async (client) => clean((await client.query(sql, params)).rows));
}

/** An optional date range, YYYY-MM-DD, both ends inclusive. */
export interface DateRange {
  from?: string;
  to?: string;
}

// ---------------------------------------------------------------------------
// answer_business_question
// ---------------------------------------------------------------------------

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "customers_by_city",
  "average_order_value",
  "month_summary",
  "top_products_in_month",
  "customers_without_recent_orders",
  "price_history",
] as const;
export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

/** Questions that need a month, and questions that use a limit. */
export const NEEDS_MONTH: ReadonlySet<BusinessQuestion> = new Set(["month_summary", "top_products_in_month"]);
export const USES_LIMIT: ReadonlySet<BusinessQuestion> = new Set(["top_products", "best_customers", "top_products_in_month"]);

/** How many days without an order counts as "no recent orders". */
export const INACTIVE_DAYS = 30;

/**
 * Runs one named question for ONE company. `month` (YYYY-MM) and `limit`
 * (1..20) were validated by the tool's schema; the tool checks which
 * question needs which before calling this.
 */
export async function answerBusinessQuestion(
  orgId: string,
  question: BusinessQuestion,
  options: { limit: number; month?: string },
): Promise<Row[]> {
  const { limit, month } = options;
  switch (question) {
    case "monthly_revenue":
      return query(QUERIES.revenueByMonth, [orgId, null, null]);
    case "top_products":
      return query(QUERIES.revenueByProduct, [orgId, null, null, limit]);
    case "best_customers":
      return query(QUERIES.revenueByCustomer, [orgId, null, null, limit]);
    case "revenue_by_category":
      return query(QUERIES.revenueByCategory, [orgId]);
    case "customers_by_city":
      return query(QUERIES.customersByCity, [orgId]);
    case "average_order_value":
      return query(QUERIES.averageOrderValue, [orgId]);
    case "month_summary":
      return query(QUERIES.monthSummary, [orgId, month]);
    case "top_products_in_month":
      return query(QUERIES.topProductsInMonth, [orgId, month, limit]);
    case "customers_without_recent_orders":
      return query(QUERIES.customersWithoutRecentOrders, [orgId, INACTIVE_DAYS]);
    case "price_history": {
      const rows = await withDb(
        async (client) =>
          (await client.query<{ product: string; current_price: number; sold_at: string[] }>(QUERIES.priceHistory, [orgId])).rows,
      );
      return clean(rows.map((r) => ({ product: r.product, current_price: r.current_price, sold_at: r.sold_at.join(", ") })));
    }
  }
}

// ---------------------------------------------------------------------------
// get_sales_summary: the same month / product / customer queries, with a range
// ---------------------------------------------------------------------------

export const SUMMARY_BY = ["month", "product", "customer"] as const;
export type SummaryBy = (typeof SUMMARY_BY)[number];

export interface SalesSummary {
  rows: Row[];
  totals: { orders: number; revenue: number };
}

/** Totals by month, product or customer for ONE company, in an optional date range. */
export async function salesSummary(orgId: string, by: SummaryBy, range: DateRange, limit: number): Promise<SalesSummary> {
  const from = range.from ?? null;
  const to = range.to ?? null;
  return withDb(async (client) => {
    const grouped =
      by === "month"
        ? await client.query(QUERIES.revenueByMonth, [orgId, from, to])
        : await client.query(by === "product" ? QUERIES.revenueByProduct : QUERIES.revenueByCustomer, [orgId, from, to, limit]);
    const totals = await client.query<{ orders: number; revenue: number }>(QUERIES.salesTotals, [orgId, from, to]);
    return { rows: clean(grouped.rows), totals: totals.rows[0] ?? { orders: 0, revenue: 0 } };
  });
}

// ---------------------------------------------------------------------------
// list_orders: filters and an opaque cursor (keyset pagination)
// ---------------------------------------------------------------------------

export interface OrderFilters extends DateRange {
  /** Part of the customer's name, case-insensitive. */
  customer?: string;
  /** Part of a product's name, case-insensitive: orders with at least one such line. */
  product?: string;
}

export interface OrderPage {
  orders: Row[];
  nextCursor: string | null;
}

/** A cursor the caller can act on: start again without it. */
export class CursorError extends Error {}

/** Turns "50%_off" into an ILIKE "contains" pattern that matches it literally. */
function containsPattern(text: string | undefined): string | null {
  if (text === undefined) return null;
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/**
 * A short fingerprint of the filters (32-bit FNV-1a, hex). The cursor carries
 * it, so a cursor from one search can't be reused with different filters and
 * silently skip rows. It is not a secret and needs none: whatever a cursor
 * says, the query still only reads the caller's company.
 */
function filterFingerprint(filters: OrderFilters): string {
  const text = JSON.stringify([filters.from ?? null, filters.to ?? null, filters.customer ?? null, filters.product ?? null]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

interface CursorPosition {
  d: string; // order_date of the last row shown, YYYY-MM-DD
  id: string; // its order_id (a bigint, as text)
  f: string; // the filter fingerprint
}

function encodeCursor(position: CursorPosition): string {
  return btoa(JSON.stringify(position)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(cursor: string, filters: OrderFilters): CursorPosition {
  let position: Partial<CursorPosition>;
  try {
    const base64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    position = JSON.parse(atob(base64)) as Partial<CursorPosition>;
  } catch {
    throw new CursorError("This cursor is not valid. Call list_orders again without cursor to start from the newest orders.");
  }
  if (
    typeof position.d !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(position.d) ||
    typeof position.id !== "string" ||
    !/^\d{1,19}$/.test(position.id) ||
    typeof position.f !== "string"
  ) {
    throw new CursorError("This cursor is not valid. Call list_orders again without cursor to start from the newest orders.");
  }
  if (position.f !== filterFingerprint(filters)) {
    throw new CursorError(
      "This cursor belongs to a search with different filters. Use the same from, to, customer and product as the call that returned it, or start again without cursor.",
    );
  }
  return position as CursorPosition;
}

/** One page of ONE company's orders, newest first. */
export async function listOrders(orgId: string, filters: OrderFilters, limit: number, cursor?: string): Promise<OrderPage> {
  const after = cursor === undefined ? undefined : decodeCursor(cursor, filters);
  // Fetch one extra row: if it comes back, there is another page.
  const rows = await withDb(
    async (client) =>
      (
        await client.query<{ order_id: string; order_date: string } & Record<string, unknown>>(QUERIES.listOrders, [
          orgId,
          filters.from ?? null,
          filters.to ?? null,
          containsPattern(filters.customer),
          containsPattern(filters.product),
          after?.d ?? null,
          after?.id ?? null,
          limit + 1,
        ])
      ).rows,
  );
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  const nextCursor =
    rows.length > limit && last ? encodeCursor({ d: last.order_date, id: last.order_id, f: filterFingerprint(filters) }) : null;
  // order_id is an internal key: it stays inside the cursor, not in the rows.
  return { orders: clean(shown.map(({ order_id: _id, ...rest }) => rest)), nextCursor };
}

// ---------------------------------------------------------------------------
// compare_designs
// ---------------------------------------------------------------------------

export const COMPARISONS = ["customer_cities", "total_revenue", "product_prices"] as const;
export type Comparison = (typeof COMPARISONS)[number];

export interface ComparisonResult {
  flat: Row[];
  normalized: Row[];
  findings: string[];
}

/** Runs the same question on staging.flat_sales and on the normalized tables, for ONE company. */
export async function compareDesigns(orgId: string, comparison: Comparison): Promise<ComparisonResult> {
  switch (comparison) {
    case "customer_cities": {
      const [flatRaw, normalizedRaw] = await withDb(async (client) => [
        (
          await client.query<{ email: string; customer: string; cities: string; city_count: number; rows: number }>(
            QUERIES.flatCustomerCities,
            [orgId],
          )
        ).rows,
        (await client.query<{ customer: string; email: string; city: string }>(QUERIES.customerCities, [orgId])).rows,
      ] as const);
      const findings: string[] = [];
      for (const f of flatRaw) {
        if (f.city_count < 2) continue;
        const stored = normalizedRaw.find((n) => n.email === f.email);
        findings.push(
          `${asUserData(f.customer)} has ${f.city_count} different cities (${asUserData(f.cities)}) on ${f.rows} rows of the flat table, ` +
            `because the city was typed again on every order and old rows were never updated (an update anomaly). ` +
            (stored
              ? `The customers table stores ONE city for this customer: ${asUserData(stored.city)}.`
              : "The customers table has no row for this email."),
        );
      }
      if (findings.length === 0) findings.push("Every customer has one city in both designs: no contradiction found.");
      return { flat: clean(flatRaw), normalized: clean(normalizedRaw), findings };
    }

    case "total_revenue": {
      const [flat, normalized] = await withDb(async (client) => [
        (await client.query<{ rows: number; list_rows_skipped: number; revenue: number }>(QUERIES.flatRevenue, [orgId])).rows[0],
        (await client.query<{ order_lines: number; revenue: number }>(QUERIES.normalizedRevenue, [orgId])).rows[0],
      ] as const);
      const findings: string[] = [];
      if (flat && normalized) {
        const gap = Math.round((normalized.revenue - flat.revenue) * 100) / 100;
        findings.push(
          flat.list_rows_skipped > 0
            ? `The flat table can only total ${flat.rows - flat.list_rows_skipped} of its ${flat.rows} rows: ${flat.list_rows_skipped} rows hold several products in one cell (breaks first normal form), so its total is ${flat.revenue}, ${gap} less than the normalized total of ${normalized.revenue}.`
            : `Both designs give the same total: ${normalized.revenue}.`,
        );
      }
      return { flat: clean(flat ? [flat] : []), normalized: clean(normalized ? [normalized] : []), findings };
    }

    case "product_prices": {
      const [flatRaw, normalizedRaw] = await withDb(async (client) => [
        (
          await client.query<{ product: string; prices_typed: string; price_count: number; rows: number }>(QUERIES.flatProductPrices, [
            orgId,
          ])
        ).rows,
        (await client.query<{ product: string; current_price: number; sold_at: string[] }>(QUERIES.productPrices, [orgId])).rows,
      ] as const);
      const findings: string[] = [];
      for (const f of flatRaw) {
        if (f.price_count < 2) continue;
        const current = normalizedRaw.find((n) => n.product === f.product);
        findings.push(
          `${asUserData(f.product)} was typed with ${f.price_count} prices (${f.prices_typed}) in the flat table. ` +
            (current
              ? `The products table keeps one CURRENT price (${current.current_price}), and each order line keeps the price of its own sale on purpose, so old orders don't change when the price does.`
              : "The products table has no row for it."),
        );
      }
      if (findings.length === 0) findings.push("Every product was typed with one price: no price differences found.");
      return {
        flat: clean(flatRaw),
        normalized: clean(normalizedRaw.map((n) => ({ ...n, sold_at: n.sold_at.join(", ") }))),
        findings,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// describe_schema: the Postgres catalog only (structure, never business rows)
// ---------------------------------------------------------------------------

/** The tables describe_schema explains, with a one-line purpose each. */
const SCHEMA_TABLES: ReadonlyArray<readonly [string, string]> = [
  ["public.categories", "Product categories, one row per category per company."],
  ["public.products", "The product catalog: name, category and CURRENT price."],
  ["public.customers", "Customers (shops), one row each: name, unique email, ONE city."],
  ["public.orders", "One row per order: number, date and the customer who placed it."],
  ["public.order_items", "Order lines: product, quantity and the unit price OF THAT SALE (a copy on purpose)."],
  ["staging.flat_sales", "The OLD flat spreadsheet, kept for comparison: every detail repeated on every row."],
];

export interface TableDescription {
  table: string;
  purpose: string;
  columns: Array<{ name: string; type: string; nullable: boolean }>;
  constraints: Array<{ type: "primary_key" | "foreign_key" | "unique" | "check"; definition: string }>;
}

const CONSTRAINT_TYPES = { p: "primary_key", f: "foreign_key", u: "unique", c: "check" } as const;

/**
 * Tables, columns and constraints, read live from the Postgres catalog.
 * Structure only: no rows, no counts, no business data. The structure is the
 * same for every company, so there is no org_id to filter on and nothing one
 * company could learn about another. (Catalog queries, so they live here and
 * not in the business-query registry.)
 */
export async function describeSchema(): Promise<TableDescription[]> {
  const names = SCHEMA_TABLES.map(([name]) => name);
  const { columns, constraints } = await withDb(async (client) => ({
    columns: (
      await client.query<{ table: string; name: string; type: string; nullable: string }>(
        `SELECT table_schema || '.' || table_name AS table, column_name AS name, data_type AS type, is_nullable AS nullable
         FROM information_schema.columns
         WHERE table_schema || '.' || table_name = ANY ($1)
         ORDER BY table_schema, table_name, ordinal_position`,
        [names],
      )
    ).rows,
    constraints: (
      await client.query<{ table: string; contype: keyof typeof CONSTRAINT_TYPES; definition: string }>(
        `SELECT n.nspname || '.' || c.relname AS table, con.contype, pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c     ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname || '.' || c.relname = ANY ($1)
           AND con.contype IN ('p', 'f', 'u', 'c')
         ORDER BY 1, array_position(ARRAY['p', 'f', 'u', 'c']::"char"[], con.contype), con.conname`,
        [names],
      )
    ).rows,
  }));

  return SCHEMA_TABLES.map(([table, purpose]) => ({
    table,
    purpose,
    columns: columns
      .filter((col) => col.table === table)
      .map((col) => ({ name: col.name, type: col.type, nullable: col.nullable === "YES" })),
    constraints: constraints
      .filter((con) => con.table === table)
      .map((con) => ({ type: CONSTRAINT_TYPES[con.contype], definition: con.definition })),
  }));
}
