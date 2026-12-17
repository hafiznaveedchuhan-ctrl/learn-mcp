/**
 * Step 05, Phase C: migrations 0002 (1NF), 0003 (2NF) and 0004 (3NF), and the
 * seed script, against the real test database (stockroom_test).
 *
 * Tests that try to break a rule run inside a transaction that is always
 * rolled back, and use their own random company ids, so they never disturb
 * the demo data or each other.
 */
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
// Step 06: migration checks and the seed are the owner's work, not the Worker's.
// Phase D: row-level security is forced, so the owner sets the company before
// touching business rows (asDemo, countsFor, setTenant). seedCompany sets it itself.
import { setTenant, withOwnerDb as withDb, withOwnerTenant } from "./owner-db";
import { DEMO_ORG_ID, seedCompany } from "../scripts/seed.ts";

const DEMO = DEMO_ORG_ID;

/** The owner, as demo-company. */
const asDemo = <T>(fn: (c: Client) => Promise<T>): Promise<T> => withOwnerTenant(DEMO, fn);
const TABLES = ["categories", "products", "customers", "orders", "order_items"] as const;

/** A fresh company id shaped like a Better Auth id. */
const newOrgId = (label: string) => `${label}${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 40);

/** Runs `fn` inside BEGIN ... ROLLBACK, so nothing it writes is kept. */
async function inRolledBackTransaction(fn: (c: Client) => Promise<void>): Promise<void> {
  await withDb(async (c) => {
    await c.query("BEGIN");
    try {
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  });
}

/** Row counts of the five tables for one company. */
async function countsFor(orgId: string): Promise<Record<(typeof TABLES)[number], number>> {
  return withOwnerTenant(orgId, async (c) => {
    const result = {} as Record<(typeof TABLES)[number], number>;
    for (const table of TABLES) {
      const { rows } = await c.query<{ n: string }>(`SELECT count(*) AS n FROM public.${table} WHERE org_id = $1`, [orgId]);
      result[table] = Number(rows[0]?.n);
    }
    return result;
  });
}

describe("1NF, 2NF and 3NF: the data moved completely", () => {
  it("1NF: 196 flat rows become 200 order lines, each cell one value", async () => {
    const { rows } = await asDemo((c) =>
      c.query<{ lines: string; list_cells: string }>(
        `SELECT count(*) AS lines,
                count(*) FILTER (WHERE product_name LIKE '%,%' OR category LIKE '%,%') AS list_cells
         FROM staging.sales_1nf WHERE org_id = $1`,
        [DEMO],
      ),
    );
    expect(rows[0]).toEqual({ lines: "200", list_cells: "0" });
  });

  it("3NF row counts match the flat table: 4 categories, 11 products, 9 customers, 100 orders, 200 items", async () => {
    const flat = await asDemo((c) =>
      c.query<{ orders: string; customers: string }>(
        `SELECT count(DISTINCT order_number) AS orders, count(DISTINCT customer_email) AS customers
         FROM staging.flat_sales WHERE org_id = $1`,
        [DEMO],
      ),
    );
    expect(flat.rows[0]).toEqual({ orders: "100", customers: "9" });
    expect(await countsFor(DEMO)).toEqual({ categories: 4, products: 11, customers: 9, orders: 100, order_items: 200 });
  });

  it("no money was lost: total sales in order_items equal the 1NF lines", async () => {
    const { rows } = await asDemo((c) =>
      c.query<{ normalized: string; first_nf: string }>(
        `SELECT (SELECT sum(quantity * unit_price) FROM public.order_items WHERE org_id = $1) AS normalized,
                (SELECT sum(quantity * unit_price) FROM staging.sales_1nf  WHERE org_id = $1) AS first_nf`,
        [DEMO],
      ),
    );
    expect(rows[0]?.normalized).toBe(rows[0]?.first_nf);
  });

  it("3NF removes the contradiction: Ayesha General Store is ONE customer, in Islamabad", async () => {
    const { rows } = await asDemo((c) =>
      c.query("SELECT name, city FROM public.customers WHERE org_id = $1 AND email = 'ayesha@ayeshastore.example'", [DEMO]),
    );
    expect(rows).toEqual([{ name: "Ayesha General Store", city: "Islamabad" }]);
  });

  it("copy on purpose: cooking oil sold at 2300 before July and 2450 after; the catalog says 2450", async () => {
    const { rows } = await asDemo((c) =>
      c.query<{ period: string; prices: string }>(
        `SELECT CASE WHEN o.order_date < DATE '2026-07-01' THEN 'before' ELSE 'after' END AS period,
                string_agg(DISTINCT i.unit_price::text, ',') AS prices
         FROM public.order_items i
         JOIN public.orders o   ON o.org_id = i.org_id AND o.order_id = i.order_id
         JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
         WHERE i.org_id = $1 AND p.name = 'Cooking Oil 5L'
         GROUP BY 1 ORDER BY 1`,
        [DEMO],
      ),
    );
    expect(rows).toEqual([
      { period: "after", prices: "2450.00" },
      { period: "before", prices: "2300.00" },
    ]);
    const catalog = await asDemo((c) =>
      c.query("SELECT price FROM public.products WHERE org_id = $1 AND name = 'Cooking Oil 5L'", [DEMO]),
    );
    expect(catalog.rows).toEqual([{ price: "2450.00" }]);
  });
});

describe("the company is in every key (book lesson 19.7)", () => {
  it("every primary key, foreign key and UNIQUE constraint on the five tables includes org_id", async () => {
    const { rows } = await withDb((c) =>
      c.query<{ tbl: string; conname: string; has_org: boolean; refs_org: boolean | null }>(
        `SELECT con.conrelid::regclass::text AS tbl,
                con.conname,
                bool_or(a.attname = 'org_id') AS has_org,
                -- for a foreign key: does the referenced side include org_id too?
                (SELECT bool_or(ra.attname = 'org_id')
                   FROM unnest(con.confkey) AS rk (attnum)
                   JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = rk.attnum) AS refs_org
         FROM pg_constraint con
         JOIN unnest(con.conkey) AS k (attnum) ON true
         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
         WHERE con.contype IN ('p', 'f', 'u')
           AND con.conrelid = ANY (ARRAY['public.categories', 'public.products', 'public.customers',
                                         'public.orders', 'public.order_items']::regclass[])
         GROUP BY con.oid, con.conrelid, con.conname, con.confkey, con.confrelid`,
      ),
    );
    // 2 + 3 + 2 + 3 + 3 constraints (see 0004_third_normal_form.sql).
    expect(rows).toHaveLength(13);
    for (const row of rows) {
      expect(row.has_org, `${row.tbl}.${row.conname}`).toBe(true);
      if (row.refs_org !== null) expect(row.refs_org, `${row.tbl}.${row.conname} references`).toBe(true);
    }
  });

  it("Postgres REFUSES an order in company A that points at a customer of company B", async () => {
    const a = newOrgId("companya");
    const b = newOrgId("companyb");
    await inRolledBackTransaction(async (c) => {
      await setTenant(c, b);
      const { rows } = await c.query<{ customer_id: string }>(
        "INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'B Shop', 'b@shop.example', 'Lahore') RETURNING customer_id",
        [b],
      );
      const bCustomer = rows[0]!.customer_id;
      // Act as A now. The foreign key check is not filtered by row-level
      // security, so it is the composite key (org_id, customer_id) that refuses.
      await setTenant(c, a);
      await expect(
        c.query(
          "INSERT INTO public.orders (org_id, order_number, order_date, customer_id) VALUES ($1, 'SO-X-1', DATE '2026-11-01', $2)",
          [a, bCustomer],
        ),
      ).rejects.toThrow(/violates foreign key constraint/);
    });
  });
});

describe("constraints refuse bad rows", () => {
  it("CHECK: quantity 0, a negative unit price and a negative product price are refused", async () => {
    const org = newOrgId("checkco");
    await inRolledBackTransaction(async (c) => {
      await setTenant(c, org);
      const cat = await c.query<{ category_id: string }>(
        "INSERT INTO public.categories (org_id, name) VALUES ($1, 'Grocery') RETURNING category_id",
        [org],
      );
      const categoryId = cat.rows[0]!.category_id;
      await c.query("SAVEPOINT s");
      await expect(
        c.query("INSERT INTO public.products (org_id, name, category_id, price) VALUES ($1, 'Bad', $2, -1)", [org, categoryId]),
      ).rejects.toThrow(/violates check constraint/);
      await c.query("ROLLBACK TO SAVEPOINT s");

      const prod = await c.query<{ product_id: string }>(
        "INSERT INTO public.products (org_id, name, category_id, price) VALUES ($1, 'Rice', $2, 100) RETURNING product_id",
        [org, categoryId],
      );
      const cust = await c.query<{ customer_id: string }>(
        "INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Shop', 'shop@x.example', 'Multan') RETURNING customer_id",
        [org],
      );
      const ord = await c.query<{ order_id: string }>(
        "INSERT INTO public.orders (org_id, order_number, order_date, customer_id) VALUES ($1, 'SO-1', DATE '2026-11-01', $2) RETURNING order_id",
        [org, cust.rows[0]!.customer_id],
      );
      const line = (quantity: number, unitPrice: number) =>
        c.query(
          "INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 1, $3, $4, $5)",
          [org, ord.rows[0]!.order_id, prod.rows[0]!.product_id, quantity, unitPrice],
        );

      await c.query("SAVEPOINT s");
      await expect(line(0, 100)).rejects.toThrow(/violates check constraint/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      await expect(line(1, -5)).rejects.toThrow(/violates check constraint/);
    });
  });

  it("UNIQUE: the same email twice in one company is refused; in another company it is fine", async () => {
    const one = newOrgId("uniqueone");
    const two = newOrgId("uniquetwo");
    await inRolledBackTransaction(async (c) => {
      const add = async (org: string) => {
        await setTenant(c, org); // act as that company (row-level security)
        return c.query("INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Shop', 'same@shop.example', 'Quetta')", [org]);
      };
      await add(one);
      await add(two); // another company: allowed
      await expect(add(one)).rejects.toThrow(/duplicate key value violates unique constraint/);
    });
  });
});

describe("seed script (scripts/seed.ts)", () => {
  it("copies all of the demo company's data into a new company", async () => {
    const org = newOrgId("seedcopy");
    const inserted = await withDb((c) => seedCompany(c, org));
    // descriptions: 0, because the INSERT already copied them (step 08); the backfill only fills missing ones.
    expect(inserted).toEqual({ categories: 4, products: 11, descriptions: 0, customers: 9, orders: 100, order_items: 200, flat_sales: 196 });
    expect(await countsFor(org)).toEqual(await countsFor(DEMO));
  });

  it("is safe to run twice: the second run inserts nothing", async () => {
    const org = newOrgId("seedtwice");
    await withDb((c) => seedCompany(c, org));
    const second = await withDb((c) => seedCompany(c, org));
    expect(second).toEqual({ categories: 0, products: 0, descriptions: 0, customers: 0, orders: 0, order_items: 0, flat_sales: 0 });
    expect(await countsFor(org)).toEqual({ categories: 4, products: 11, customers: 9, orders: 100, order_items: 200 });
  });

  it("step 08: copies the 11 product descriptions (no embeddings), and a re-seed backfills only missing ones", async () => {
    const org = newOrgId("seeddesc");
    const described = () =>
      withOwnerTenant(org, async (c) =>
        (
          await c.query<{ described: number; embedded: number }>(
            `SELECT count(*) FILTER (WHERE description IS NOT NULL)::int AS described,
                    count(description_embedding)::int AS embedded
               FROM public.products WHERE org_id = $1`,
            [org],
          )
        ).rows[0]!,
      );

    await withDb((c) => seedCompany(c, org));
    expect(await described()).toEqual({ described: 11, embedded: 0 });

    // Simulate a company seeded BEFORE 0009: the owner blanks its descriptions.
    await withOwnerTenant(org, (c) => c.query("UPDATE public.products SET description = NULL WHERE org_id = $1", [org]));
    expect(await described()).toEqual({ described: 0, embedded: 0 });

    // A re-seed inserts no rows, but fills exactly the 11 missing descriptions...
    const refill = await withDb((c) => seedCompany(c, org));
    expect(refill).toEqual({ categories: 0, products: 0, descriptions: 11, customers: 0, orders: 0, order_items: 0, flat_sales: 0 });
    expect(await described()).toEqual({ described: 11, embedded: 0 });
    // ...and they match demo-company's, sentence for sentence.
    const sentences = (orgId: string) =>
      withOwnerTenant(orgId, async (c) =>
        (await c.query<{ name: string; description: string }>("SELECT name, description FROM public.products WHERE org_id = $1 ORDER BY name", [orgId]))
          .rows,
      );
    expect(await sentences(org)).toEqual(await sentences(DEMO));

    // A third run has nothing left to fill.
    expect((await withDb((c) => seedCompany(c, org))).descriptions).toBe(0);
  }, 120_000);

  it("refuses demo-company and badly shaped ids as the target", async () => {
    await withDb(async (c) => {
      await expect(seedCompany(c, DEMO)).rejects.toThrow(/not demo-company/);
      await expect(seedCompany(c, "x'; DROP TABLE orders; --")).rejects.toThrow(/does not look like a company id/);
    });
  });
});
