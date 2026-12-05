Live MCP URL: https://learn-mcp-step-05.hafiznaveedchuhan.workers.dev/mcp

# Step 05 notes: Relational databases and normal forms with Neon

Business data now lives in Neon Postgres (branch `step-05`, with `step-05-dev` to experiment on and `step-05-test` / database `stockroom_test` for the test run). D1 still holds only sign-in data. The KV notes from steps 2 to 4 are gone.

All numbers below come from the real migrations and tests (`npm test`: 82 passed), not from guesses.

## 1. The flat spreadsheet: `staging.flat_sales` (migration 0001)

One row per order line, 196 rows, 12 past months (2025-12-01 to 2026-11-30), all owned by the fixed demo company `demo-company`. The customer's name, email and city and the product's name, category and price are typed again on every row. Three orders (SO-2026-0097 to 0099) squeeze several products into one cell.

`demo-company` is a fixed id, not a random one, so every branch and every test run gets exactly the same rows, and the seed script can copy them by name. No D1 organization has that id, so no sign-in token can carry it: nobody sees the demo rows through the tools, they are only copied.

The three anomalies, run on `step-05-dev` inside `BEGIN ... ROLLBACK` (files in `db/anomalies/`):

| Anomaly | What happened |
|---|---|
| Update | Ayesha General Store (one email) shows two cities, "Islamabad, Lahore", on 24 rows. After updating Karachi Foods' city on one row only: Karachi on 24 rows, Hyderabad on 1. |
| Insert | A new product with no order yet was refused: `null value in column "order_number" ... violates not-null constraint`. |
| Delete | Deleting order SO-2026-0100 (1 row) left 0 rows for Saffron 10g and 0 rows for Gwadar Fresh: a product's price and a customer's details vanished with one order line. |

## 2. First normal form (migration 0002, `staging.sales_1nf`)

**Rule.** Each cell holds one value, and there are no repeating groups.

**Columns that break it.** `product_name`, `category`, `unit_price` and `quantity` on SO-2026-0097, 0098 and 0099, for example `'Basmati Rice 5kg, Chickpeas 1kg'` with quantity `'2, 4'`. A value hidden inside a list can't be totalled, sorted or joined.

**The migration.** One row per order line. The four list cells are split side by side with `unnest(string_to_array(...)) WITH ORDINALITY`, so the first product keeps the first category, price and quantity. Prices become `numeric(10,2)` and quantities `integer`. Key: `(org_id, order_number, line_no)`.

**Result.** 196 flat rows became 200 lines, with no list cells left.

## 3. Second normal form (migration 0003, `staging.orders_2nf` + `staging.order_lines_2nf`)

**Rule.** Every non-key column depends on the whole key, not on part of it.

**Columns that break it.** The 1NF key is `(org_id, order_number, line_no)`. `order_date`, `customer_name`, `customer_email` and `customer_city` depend on the order alone (`org_id, order_number`), so they repeat on every line of the order.

**The migration.** Split into `orders_2nf` (one row per order) and `order_lines_2nf` (one row per line, with a foreign key `(org_id, order_number)` to its order).

**Result.** 100 orders and 200 lines.

## 4. Third normal form (migration 0004, the final tables)

**Rule.** No non-key column depends on another non-key column. Each fact is stored once, in the table it describes.

**Columns that break it.**
- In `orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, not on the order.
- In `order_lines_2nf`, `category` depends on `product_name`, not on the line.

**The migration.** `customers`, `categories` and `products` get their own tables; `orders` and `order_items` point at them by key.

**Result.** 4 categories, 11 products, 9 customers, 100 orders, 200 order items. The total value of all sales is the same in `order_items` as in the 1NF lines (a test checks it).

### Ayesha General Store: one customer, one city (Islamabad)

In the flat table Ayesha's one email has two cities: Lahore on orders before 2026-07-01 and Islamabad after, because she moved and only new rows were typed with the new city. `customers` keeps **one** city per customer, the one on her **latest** order: Islamabad. That is the true current fact; the old rows were never corrected, they were just old.

This is exactly the contradiction 3NF removes. In the flat and 2NF tables the city depends on the customer, but is stored on every order, so the copies can disagree. In 3NF the city is stored once, in `customers`, so there is nothing left to disagree with. If she moves again, one row changes.

## 5. The copy on purpose: `order_items.unit_price`

`products.price` is the **current** catalog price (Cooking Oil 5L: 2450.00). `order_items.unit_price` is the price on **that sale**: Cooking Oil sold at 2300.00 before 2026-07-01 and at 2450.00 after (a test checks both).

Strictly, storing a price on each line repeats a fact about the product, which 3NF would move to `products`. We keep it on purpose because it is a **different fact**: what the customer actually paid on that day. If we read the price from `products`, every old invoice and every past month's revenue would change the day the catalog price changes. A sale's price must never move after the sale.

## 6. The company is in every key

Following book lesson 19.7, every row carries `org_id`, and:

- every primary key starts with it: `(org_id, category_id)`, `(org_id, product_id)`, `(org_id, customer_id)`, `(org_id, order_id)`, `(org_id, order_id, line_no)`;
- every foreign key includes it, for example `orders (org_id, customer_id) -> customers (org_id, customer_id)`;
- every UNIQUE rule is per company: `(org_id, name)` for categories and products, `(org_id, email)` for customers, `(org_id, order_number)` for orders.

So a row can only point at a row of the **same** company. A test inserts an order in company A that points at a customer of company B, and Postgres refuses it (`violates foreign key constraint`). Another test checks all 13 primary key, foreign key and UNIQUE constraints include `org_id`.

**Other constraints:** every column is `NOT NULL`. CHECK: `quantity > 0`, `unit_price >= 0`, `price >= 0`, `line_no > 0`, names not blank, email contains `@`. Tests show quantity 0 and negative prices are refused, and the same email twice in one company is refused (while the same email in another company is allowed).

## 7. Seed your own company

The tools (prompt 6) only show the signed-in company's rows, and the demo rows belong to `demo-company`, so copy them into your company first.

1. Sign in to the local server (`npm run dev`, then connect from Claude or the MCP Inspector) with your account.
2. Find your company id in the **local** D1:
   ```
   npx wrangler d1 execute learn-mcp-step-05-auth --local --command "SELECT o.id, o.name FROM organization o JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId WHERE u.email = 'YOUR_EMAIL'"
   ```
3. Copy the demo data into it on `step-05-dev`:
   ```
   npm run db:seed:dev -- <your-org-id>
   ```

The seed copies the five tables and the flat table (compare_designs reads the flat table for your company), in one transaction, and is safe to run twice: the second run inserts 0 rows (a test checks it). It refuses `demo-company` and anything not shaped like a company id, and prints only row counts. It is a developer script, not an MCP tool, so taking the company id as an argument here does not break the "no company id in tool input" rule.

For the deployed server (prompt 7) the sign-in data is in the **remote** D1, so the id is different: run the same query with `--remote` and seed `step-05` with `npm run db:seed:step-05 -- <your-org-id>`.

## 8. ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "has lines"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per org"
    }
    products {
        text org_id PK, FK
        bigint product_id PK
        text name "UNIQUE per org"
        bigint category_id FK
        numeric price "current price, >= 0"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per org"
        text city "one city"
    }
    orders {
        text org_id PK, FK
        bigint order_id PK
        text order_number "UNIQUE per org"
        date order_date
        bigint customer_id FK
    }
    order_items {
        text org_id PK, FK
        bigint order_id PK, FK
        int line_no PK
        bigint product_id FK
        int quantity "> 0"
        numeric unit_price "price on that sale, copy on purpose"
    }
```

## 9. The three read-only tools

All SQL lives in `src/sales.ts` as fixed text, values are passed as parameters, and every query filters `WHERE org_id = $1` with the company from the token. No tool accepts SQL, a company or a user. All three are marked `readOnlyHint: true`. Names, emails and cities come back wrapped as user data («...»).

| Tool | What it does |
|---|---|
| `describe_schema` | Tables, columns, primary keys, foreign keys, UNIQUE and CHECK rules, read from the Postgres catalog. No rows, no counts, no business data. |
| `answer_business_question` | One of ten fixed questions: monthly_revenue, top_products, best_customers, revenue_by_category, customers_by_city, average_order_value, month_summary, top_products_in_month, customers_without_recent_orders, price_history. `limit` (1 to 20) and `month` (YYYY-MM) are checked before anything runs. |
| `compare_designs` | Runs the same question on `staging.flat_sales` and on the normalized tables: customer_cities (Ayesha's two cities), total_revenue (list cells can't be summed), product_prices (Cooking Oil at 2300 and 2450). |

`list_company_members` (admin only) is unchanged from step 04.

## 10. Deployment

- Migrations 0001 to 0004 applied cleanly on the fresh Neon branch `step-05` (`npm run db:migrate:step-05`).
- D1 `learn-mcp-step-05-auth`: auth migrations 0001 and 0002 applied with `--remote`.
- Secrets `BETTER_AUTH_SECRET` and `DATABASE_URL` (pooled string of `step-05`) set with `wrangler secret put`; never committed.
- I signed in as a test user, found the company id in the remote D1, and seeded it: 4 categories, 11 products, 9 customers, 100 orders, 200 order items, 196 flat rows.
- Live check: Claude and ChatGPT both returned the same top 3 customers: Ayesha General Store 200,640; Karachi Foods 197,300; Quetta Wholesale 194,280. The monthly revenue total (1,264,920) matches the category total. Screenshots: `claude.png`, `chatgpt.png`.

## Questions

### 1. What does this step do, in two sentences?
Step 05 moves Stockroom's business data out of KV notes and into Neon Postgres: a messy flat sales spreadsheet is normalized through 1NF, 2NF and 3NF into customers, categories, products, orders and order_items, with the company (org_id) in every key. Claude and ChatGPT read it only through three read-only tools (describe_schema, answer_business_question, compare_designs) that run fixed, parameterized SQL, never SQL written by the model.

### 2. One design decision I made, and why.
I put org_id inside every primary key and every foreign key, for example order_items references orders through (org_id, order_id). This means Postgres itself refuses a row that points at another company's row, so isolation does not depend only on my WHERE clauses. The test in `test/normalized.test.ts` that links company A's order to company B's customer proves Postgres rejects it.

### 3. One thing Claude proposed that I changed, and why.
Claude's first data plan dated the sample sales up to 2026-12-31, but the step was built on 2026-12-05, so the data would contain future sales and "this month" or "last month" answers would be wrong. I changed it to twelve full past months, 2025-12-01 to 2026-11-30, and a test checks that no order is after 2026-11-30. I also made `staging.flat_sales` carry org_id, because compare_designs reads the flat table and without it one company could see another's spreadsheet rows.

### 4. Where does the company identity come from, and which test proves isolation holds?
The company comes only from the verified sign-in token: the org_id claim, read with `requireIdentity(ctx).orgId`, with membership re-checked in D1 on every request. No tool takes a company, user or SQL input, and every query in `src/sales.ts` filters `WHERE org_id = $1` as a parameter. The test "cross-company: Ben's token sees none of Rosa's rows in describe_schema/answer_business_question/compare_designs" (`test/sales.test.ts`) proves it: Ben makes all 14 calls and gets none of Rosa's rows or her total, and the control shows Rosa's own token does see them.

## Test results

- 82 tests pass (7 files) against a dedicated test database: Neon branch `step-05-test`, database `stockroom_test`. The test setup refuses to run on any database not named `stockroom_test`, so `step-05` and `step-05-dev` can never be wiped.
- Includes: the migration runner (order, checksum, rerun, rollback), the three anomalies, the 1NF/2NF/3NF counts and money totals, constraint refusals, a cross-company foreign key refused by Postgres, the seed run twice, the ten questions against hand-worked numbers (total 1150 over 4 orders, average 287.5), and the cross-company tool test with its control.

## Problems found and fixed

- `compatibility_date` is 2026-12-04, not the build day: the pinned workerd supports dates only up to 2026-12-04, and the tests failed with 2026-12-05.
- Neon offered auto-delete after 1 day for new branches; I set every branch to never expire so the graded server keeps its data.
- Connection strings: pooled for the Worker (many short connections), direct for the migration runner (it holds an advisory lock that a transaction pooler would drop). I checked every file with the password masked before using it, and `git check-ignore` before every commit.
- `pg` prints an SSL-mode warning (`require` is treated as `verify-full`). The connection is already fully verified, so nothing is weaker; left as is.

## Reflection

- What I learned: how normal forms keep each fact in one place, and how putting org_id in composite keys makes the database itself enforce tenant isolation.
- What was hard and how I got past it: keeping five different connection strings (dev, step-05, test, pooled and direct) in the right git-ignored files; I checked each one with the password masked and confirmed with `git check-ignore` before every commit.
- What I will learn next on my own: Postgres row-level security and Hyperdrive, which step 06 adds on top of this design.