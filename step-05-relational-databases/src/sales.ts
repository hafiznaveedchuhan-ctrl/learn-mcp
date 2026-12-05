import { withDb } from "./db";
import { asUserData } from "./user-data";

/**
 * The ONLY place with sales SQL. Every query is FIXED text written and
 * reviewed here, with parameters ($1, $2, ...) for the values: the model never
 * sends SQL, and a value can never change what a query does.
 *
 * Tenant rule: every function that reads business rows takes `orgId` as its
 * FIRST argument, and every query filters WHERE org_id = $1. The caller
 * (src/server.ts) passes requireIdentity(ctx).orgId: the company from the
 * verified token, never from tool input. The flat table is filtered the same
 * way (section 6b of the plan), so the old design can't leak another
 * company's rows either.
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

// Revenue is always the price on each sale (order_items.unit_price), never
// today's catalog price, so past months never change when a price does.
const LINE_TOTAL = "i.quantity * i.unit_price";
const JOIN_ITEMS = "JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id";
const JOIN_PRODUCT = "JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id";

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
      return query(
        `SELECT to_char(o.order_date, 'YYYY-MM')            AS month,
                count(DISTINCT o.order_id)::int              AS orders,
                round(sum(${LINE_TOTAL}), 2)::float8         AS revenue
         FROM public.orders o ${JOIN_ITEMS}
         WHERE o.org_id = $1
         GROUP BY 1 ORDER BY 1`,
        [orgId],
      );

    case "top_products":
      return query(
        `SELECT p.name AS product, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
         FROM public.order_items i ${JOIN_PRODUCT}
         WHERE i.org_id = $1
         GROUP BY p.product_id, p.name
         ORDER BY revenue DESC, product
         LIMIT $2`,
        [orgId, limit],
      );

    case "best_customers":
      return query(
        `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders,
                round(sum(${LINE_TOTAL}), 2)::float8 AS spend
         FROM public.customers c
         JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
         ${JOIN_ITEMS}
         WHERE c.org_id = $1
         GROUP BY c.customer_id, c.name, c.city
         ORDER BY spend DESC, customer
         LIMIT $2`,
        [orgId, limit],
      );

    case "revenue_by_category":
      return query(
        `SELECT cat.name AS category, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
         FROM public.order_items i ${JOIN_PRODUCT}
         JOIN public.categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
         WHERE i.org_id = $1
         GROUP BY cat.category_id, cat.name
         ORDER BY revenue DESC, category`,
        [orgId],
      );

    case "customers_by_city":
      return query(
        `SELECT city, count(*)::int AS customers
         FROM public.customers
         WHERE org_id = $1
         GROUP BY city ORDER BY customers DESC, city`,
        [orgId],
      );

    case "average_order_value":
      return query(
        `WITH totals AS (
           SELECT o.order_id, sum(${LINE_TOTAL}) AS total
           FROM public.orders o ${JOIN_ITEMS}
           WHERE o.org_id = $1
           GROUP BY o.order_id
         )
         SELECT count(*)::int                                AS orders,
                coalesce(round(sum(total), 2), 0)::float8    AS revenue,
                coalesce(round(avg(total), 2), 0)::float8    AS average_order_value
         FROM totals`,
        [orgId],
      );

    case "month_summary":
      return query(
        `SELECT $2::text                                         AS month,
                count(DISTINCT o.order_id)::int                  AS orders,
                count(DISTINCT o.customer_id)::int               AS customers,
                coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS revenue
         FROM public.orders o ${JOIN_ITEMS}
         WHERE o.org_id = $1
           AND date_trunc('month', o.order_date) = to_date($2, 'YYYY-MM')`,
        [orgId, month],
      );

    case "top_products_in_month":
      return query(
        `SELECT p.name AS product, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
         FROM public.orders o ${JOIN_ITEMS} ${JOIN_PRODUCT}
         WHERE o.org_id = $1
           AND date_trunc('month', o.order_date) = to_date($2, 'YYYY-MM')
         GROUP BY p.product_id, p.name
         ORDER BY revenue DESC, product
         LIMIT $3`,
        [orgId, month, limit],
      );

    case "customers_without_recent_orders":
      // Measured from the company's LATEST order, not from today, so the
      // answer is the same whenever it is asked about the same data.
      return query(
        `WITH last_orders AS (
           SELECT c.name, c.city, max(o.order_date) AS last_order
           FROM public.customers c
           JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
           WHERE c.org_id = $1
           GROUP BY c.customer_id, c.name, c.city
         ),
         latest AS (SELECT max(order_date) AS day FROM public.orders WHERE org_id = $1)
         SELECT l.name AS customer, l.city,
                to_char(l.last_order, 'YYYY-MM-DD')    AS last_order,
                (latest.day - l.last_order)::int       AS days_before_latest_order
         FROM last_orders l, latest
         WHERE l.last_order < latest.day - $2::int
         ORDER BY l.last_order, customer`,
        [orgId, INACTIVE_DAYS],
      );

    case "price_history": {
      const rows = await withDb(async (client) =>
        (
          await client.query<{ product: string; current_price: number; sold_at: string[] }>(
            `SELECT p.name AS product, p.price::float8 AS current_price,
                    array_agg(DISTINCT i.unit_price ORDER BY i.unit_price)::text[] AS sold_at
             FROM public.products p
             JOIN public.order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
             WHERE p.org_id = $1
             GROUP BY p.product_id, p.name, p.price
             HAVING count(DISTINCT i.unit_price) > 1 OR bool_or(i.unit_price <> p.price)
             ORDER BY product`,
            [orgId],
          )
        ).rows,
      );
      return clean(rows.map((r) => ({ product: r.product, current_price: r.current_price, sold_at: r.sold_at.join(", ") })));
    }
  }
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
            `SELECT customer_email AS email, min(customer_name) AS customer,
                    string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities,
                    count(DISTINCT customer_city)::int AS city_count,
                    count(*)::int AS rows
             FROM staging.flat_sales
             WHERE org_id = $1
             GROUP BY customer_email ORDER BY customer`,
            [orgId],
          )
        ).rows,
        (
          await client.query<{ customer: string; email: string; city: string }>(
            "SELECT name AS customer, email, city FROM public.customers WHERE org_id = $1 ORDER BY name",
            [orgId],
          )
        ).rows,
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
        (
          await client.query<{ rows: number; list_rows_skipped: number; revenue: number }>(
            // A list cell ("1850.00, 420.00") can't be multiplied, so the flat
            // table can only total its single-value rows.
            `SELECT count(*)::int AS rows,
                    count(*) FILTER (WHERE unit_price LIKE '%,%' OR quantity LIKE '%,%')::int AS list_rows_skipped,
                    coalesce(round(sum(unit_price::numeric * quantity::numeric)
                      FILTER (WHERE unit_price NOT LIKE '%,%' AND quantity NOT LIKE '%,%'), 2), 0)::float8 AS revenue
             FROM staging.flat_sales
             WHERE org_id = $1`,
            [orgId],
          )
        ).rows[0],
        (
          await client.query<{ order_lines: number; revenue: number }>(
            `SELECT count(*)::int AS order_lines, coalesce(round(sum(quantity * unit_price), 2), 0)::float8 AS revenue
             FROM public.order_items WHERE org_id = $1`,
            [orgId],
          )
        ).rows[0],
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
          await client.query<{ product: string; prices_typed: string; price_count: number; rows: number }>(
            `SELECT product_name AS product,
                    string_agg(DISTINCT unit_price, ', ' ORDER BY unit_price) AS prices_typed,
                    count(DISTINCT unit_price)::int AS price_count,
                    count(*)::int AS rows
             FROM staging.flat_sales
             WHERE org_id = $1 AND product_name NOT LIKE '%,%'
             GROUP BY product_name ORDER BY product`,
            [orgId],
          )
        ).rows,
        (
          await client.query<{ product: string; current_price: number; sold_at: string[] }>(
            `SELECT p.name AS product, p.price::float8 AS current_price,
                    array_remove(array_agg(DISTINCT i.unit_price ORDER BY i.unit_price), NULL)::text[] AS sold_at
             FROM public.products p
             LEFT JOIN public.order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
             WHERE p.org_id = $1
             GROUP BY p.product_id, p.name, p.price ORDER BY product`,
            [orgId],
          )
        ).rows,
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
// describe_schema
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
 * company could learn about another.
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
