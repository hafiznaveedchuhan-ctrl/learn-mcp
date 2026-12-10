Live: https://learn-mcp-step-09.hafiznaveedchuhan.workers.dev/mcp

# Step 09 notes: generative UI with MCP Apps

## Live server and clients

- Claude: Ben @ Lahore Supplies (enterprise tier).
- ChatGPT: Rosa @ Karachi Traders (shared tier).

| Check | Ben (Claude) | Rosa (ChatGPT) |
|---|---|---|
| OrdersTable (`list_orders`) + Next page | rendered; Next page works | the first call showed ChatGPT's own markdown table (no widget); after a Refresh of the connector, the widget rendered with Next page |
| SalesChart (`get_sales_summary`) | rendered | not run in ChatGPT |
| OrderForm (`open_order_form`) | rendered (submit not run) | rendered; order **SO-2026-0101** created from the form (1,650.00) |

- **Live isolation check:** from Ben's connector, `list_orders` from 2026-12-01 returned "no orders", so Rosa's SO-2026-0101 is not visible to Ben.
- Screenshots: `claude.png`, `chatgpt.png` and `chatgpt-order-form.png` in this folder.

## What was built

- **Three widgets**, each a React app rendered inline in the chat:
  - **OrdersTable**, linked to `list_orders`;
  - **SalesChart**, linked to `get_sales_summary`;
  - **OrderForm**, linked to `open_order_form`, a new read-only tool. The form saves through `create_order` via `app.callServerTool`, so the write goes through the host and the server's own checks.
- **MCP Apps:** `@modelcontextprotocol/ext-apps` 2.0.4 (`registerAppTool`, `registerAppResource`, `RESOURCE_MIME_TYPE`). Standard APIs only, nothing client-specific.
- **Build:** React 19, Vite and `vite-plugin-singlefile`. `npm run build:widgets` writes one self-contained `widgets/dist/<name>.html` per widget, and the Worker imports it as text.
- **Choosing the widget (Phase F):** each widget tool's description names its screen (TABLE, CHART or FORM) and ends with a "Not for" line pointing to the other tools.

## Resources

- Own Neon branch `step-09`, created from `step-08`.
- Own D1 (`learn-mcp-step-09-auth`), KV (`learn-mcp-step-09-settings`), two Hyperdrive configs (query caching off) and a fresh `BETTER_AUTH_SECRET`.
- **Dev and tests reuse `step-08-dev` and `step-08-test`.** The Neon free plan is at 10/10 branches, and `step-07-dev` and `step-07-test` can't be deleted because they have child branches.

## Tenant isolation

- **Widget pages are static.** The HTML holds no company data. Data reaches a widget only through tool results, which are produced inside `forTenant` with the company from the verified token.
- **Tests that prove it:**
  - `test/tenancy/surfaces.test.ts` **S1:** the resource list is the same for both companies.
  - `test/widgets-orders.test.ts` **C-T2**, `test/widgets-sales.test.ts` **D-T2** and `test/widgets-order-form.test.ts` **E-T2:** each widget page is byte-identical for both companies and contains no orgId.
  - `test/tenancy/tools.test.ts` **T1:** the read tools, including `open_order_form`, never show the other company's data (both directions).
  - `test/tenancy/tools.test.ts` **T2:** a forged cursor (the "Next page" path) still returns only the caller's orders.
  - `test/widgets-order-form.test.ts` **E-T3:** each company's form lists only its own customers and products.
  - `test/widgets-order-form.test.ts` **E-T4:** a customer or product taken from the other company's form is refused by `create_order`, and nothing is written.

## Tests

- **262/262 in 36 files** (1,033.85 s, the Phase G full run).
- What the widget tests cover:
  - **C-T3:** a source scan with no `innerHTML`, `dangerouslySetInnerHTML`, `eval` or the like;
  - **B-T2:** no external `src` or `href` in the built pages;
  - a 600 KB size cap per widget;
  - **G-T1/G-T2:** tool results stay under 130 KB, including the worst case of 200 customers and 200 products;
  - **G-T3:** a text fallback for clients without widgets;
  - **F-T1:** the descriptions.
- **CI:** `.github/workflows/step-09-retrieval.yml` (typecheck, which also builds the widgets, plus the offline retrieval eval) is green.

## Commits

| Phase | Commit |
|---|---|
| A | 53b96a8 |
| B | 581e402 |
| C | 3999312 |
| D | 079afc1 |
| E | ca74282 |
| F | a241544 |
| G | e64e244 (CI green) |
| H | f018c38 |
| Screenshots | c60904a |

In step-09-generative-ui-mcp-apps/NOTES.md, replace the three TODO sections with exactly this text (no other changes). Reflection must stay the LAST section.

## Four questions (1–4)

1. **What does this step do?** Step 09 gives the server screens: three React widgets (an orders table, a sales chart and an order form) that render inside the chat in Claude and ChatGPT, using only the standard MCP Apps APIs. The form saves an order by asking the host to call create_order, so the write goes through the server's normal checks.

2. **One design decision and why.** I copied the dev and test env files from step 08, but made a new .env.step-09 for the live branch. If I had copied step 08's live connection string, step 09's seed and embed would have written into step 08's graded database.

3. **One thing Claude proposed that I changed, and why.** Claude Code's plan created three new Neon branches (step-09, step-09-dev, step-09-test). Neon refused because the free plan was at 10/10 branches, and step-07-dev/test could not be deleted because step-08's branches are their children. I changed the plan: only step-09 is new, and dev and tests reuse step-08-dev and step-08-test.

4. **Where does the company come from, and which test proves isolation?** The company comes only from the verified token, never from a tool input. Membership is re-checked in D1 on every call, and data is read inside forTenant with row-level security. The widget page itself is static and holds no data. Proof: test/widgets-order-form.test.ts E-T4 (a customer or product from the other company's form is refused and nothing is written) and test/tenancy/tools.test.ts T2 (even a forged "Next page" cursor returns only the caller's orders). Live: Rosa's order SO-2026-0101 is not visible to Ben.

## Practice answers

Not attempted (optional, not graded).

## Reflection

- What I learned: how to show a company's orders in the chat, fetch the next page, and place a new order, all from inside a widget.
- What was hard and how I got past it: opening the order form and saving from it was new to me, but nothing was really difficult; the one surprise was ChatGPT showing its own table instead of the widget the first time, which a Refresh of the connector fixed.
- What I will learn next on my own: how a real FDE solves a client's problem from start to finish.

No git writes.

## Practice answers

Not attempted (optional, not graded).

## Known gaps

- On Phase D's first full run, one cross-company test in `test/sales.test.ts` failed once. The root cause is not proven; later runs were green.
- The local MCP Inspector was not run.
- The OrderForm submit was run live only in ChatGPT, not in Claude.
- Both companies were seeded from the same demo data.
- The exact payload byte sizes were not recorded (`console.log` from workerd tests isn't shown); the tests prove only "under 130 KB".


