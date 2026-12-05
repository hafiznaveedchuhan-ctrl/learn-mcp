Live MCP URL: https://learn-mcp-step-05.hafiznaveedchuhan.workers.dev/mcp (placeholder: not deployed yet, prompt 7)

# Step 05 notes: Relational databases and normal forms with Neon

Business data now lives in Neon Postgres (branch `step-05`, with `step-05-dev` to experiment on and `step-05-test` / database `stockroom_test` for the test run). D1 still holds only sign-in data. The KV notes from steps 2 to 4 are gone.

All numbers below come from the real migrations and tests (`npm test`: 64 passed), not from guesses.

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

## Questions

### 1.

### 2.

### 3.

### 4.

## Reflection
