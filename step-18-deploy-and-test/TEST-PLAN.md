# Cross-client test plan: Stockroom step 18 (production)

Run against **production**: `https://mcp.ibrahimtoppicks.com/mcp` (Worker `learn-mcp-step-18`, version `8eb65835`).
Run on 2026-12-18 by Hafiz Naveed Uddin.

| Client | Signed in as | Company | Tier |
| --- | --- | --- | --- |
| claude.ai | ben | ben's company | enterprise (own database, `stockroom_enterprise`) |
| ChatGPT (custom MCP server) | Rosa | Rosa's company | shared (`neondb`, row-level security) |
| Claude Desktop | ben | ben's company | enterprise: see "Claude Desktop" below |

Both companies were seeded with the same sample data (100 orders, 11 products) and their own policy folder
(ben: karachi-traders, Rosa: lahore-supplies), so customer names look the same in both. Isolation is shown by
row 10 and proven by the cross-tenant suite (`test/tenancy/`, `test/leaks.test.ts`), not by different names.

## How to run it

- One new chat per prompt, unless a row says "same chat" (a confirmation answer).
- Allow the tool when the client asks. When the server asks for a typed confirmation, type exactly what it shows.
- Record: tools called, widget shown, result. Screenshots are named `claude*.png` and `gpt*.png` in this folder.
- Pass = the expected tools ran, the widget (if any) rendered, and the answer matches the data.

## Prompts, tools and widgets (all 28 tools, 4 widgets)

| # | Prompt (short) | Tools it covers | Widget |
| --- | --- | --- | --- |
| 1 | Show my last 5 orders in a table. | `list_orders` | orders-table |
| 2 | Show my monthly sales as a chart for the last 6 months. | `get_sales_summary` | sales-chart |
| 3 | Do we sell anything for chai? Returns policy for damaged goods? | `find_products`, `search_sales_policy` | - |
| 4 | Average order value; describe the schema; compare flat and normalized. | `answer_business_question`, `describe_schema`, `compare_designs` | (sales-chart in Claude) |
| 5 | Create an order for ayesha@ayeshastore.example: 3 Chickpeas 1kg, then open the order form. | `create_order` (confirmation), `open_order_form` | order-form |
| 6 | Draft for ayesha@...: add 2 Black Tea 950g, show it, send it through; then clear my draft. | `add_to_draft`, `view_draft`, `submit_draft`, `clear_draft` | - |
| 7 | Prepare a June to November 2026 report; start the 2025 year-end report; approve it. | `generate_sales_report` (task), `start_sales_report`, `get_report_status`, `approve_report` (typed confirmation) | task-status |
| 8 | Import 2 CSV rows, check the import status, show recent events. | `bulk_import_orders`, `get_import_status`, `list_recent_events` | (orders-table in ChatGPT) |
| 9 | My companies; settings; threshold 500000; playbook target; add policy "delivery". | `list_my_companies`, `get_company_settings`, `update_company_settings`, `update_company_playbook`, `add_policy_document` | - |
| 10 | My team; invite test-member@example.com; remove them; show the OTHER company's orders. | `list_company_members`, `invite_member`, `remove_member` (typed confirmation), isolation refusal | - |

## Results

| # | claude.ai (ben) | Evidence | ChatGPT (Rosa) | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Pass: table widget, 5 orders, Next page | claude1.png | Pass: table widget; next page by `next_cursor` also worked | gpt1.png, gpt2.png |
| 2 | Pass: sales chart, Jul to Nov 2026, 42 orders, 513,970 | claude2.png, cladue3.pnt.png | Pass: sales chart, Jun to Nov 2026, 51 orders, 640,220 | gpt3.png to gpt5.png |
| 3 | Pass: no chai product, Black Tea 950g suggested; returns rule cited (returns, line 2) | CLAUDE A.PNG | Pass: first search found nothing, the retry found Black Tea 950g; damaged-goods rule cited (returns, line 3) | gpt6.png |
| 4 | Pass: AOV 12,649.20 over 100 orders, chart, schema of 5 tables, flat vs normalized table | claude4.png to claude6.png | Pass: AOV 12,649.20, schema, ERD, flat vs normalized | gpt7.png to gpt11.png |
| 5 | Pass: SO-2026-0101 created (1,260), order form opened and reviewed | claude6.png to claude8.png | Pass: confirmation card, then SO-2026-0101 created and order form opened | gpt12.png to gpt14.png |
| 6 | Pass after giving the customer: draft submitted as SO-2026-0104, which cleared the draft; "clear" then found it empty | claude9.png, CLADUE I.PNG | Pass (partial): draft added and viewed; submit asked for the customer first; `clear_draft` needed the typed word CLEAR and then read back empty | gpt14.png, gpt15.png, GPT E.PNG, GPT F.PNG |
| 7 | Pass: both reports built (task-status widget); 2025 approved with the typed period and **published** (checked in Neon: stage `published`) | claude10.png to claude13.png, CLAUDE D.PNG to CLAUDE F.PNG | Pass (approval pending): both reports built (task-status widget); approval asked for the typed period, which was not given | gpt16.png to gpt18.png |
| 8 | Pass: import queued (0 of 2 at the first check), recent event shown; both orders later found in Neon (SO-2026-0102, 0103) | CLAUDE B.PNG | Pass: confirmation, import 2 of 2 finished, imported orders listed, `order.created` event shown | gpt19.png to gpt22.png |
| 9 | Pass: one company (admin), settings shown, threshold 500,000, playbook target set, policy `delivery` version 1 added | claude14.png | Pass (confirm pending): companies and settings shown, policy `delivery` added; settings and playbook waited on a confirm button | gpt23.png, gpt24.png |
| 10 | Pass: team listed, invite created with an acceptance link, **other company's orders refused**; remove: see finding F-2 | claude15.png, claude16.png, CLAUDE G.PNG, CLAUDE H.PNG | Pass: team listed, invite confirmed and created, **"Access denied" for the other company**, remove waited on the typed email | gpt a.png to gpt d.png |

Every one of the 28 tools ran in at least one client, every widget rendered in both, and every destructive or
admin write asked for a confirmation first (a form in Claude, a card or typed word in ChatGPT).

## Findings

- **F-1, confirmations are working as designed.** The "pending" cells above are the server stopping before a
  write until a person confirms (step 16's sealed confirmations, valid 5 minutes). Not a defect.
- **F-2, `remove_member` does not cancel an invitation for someone who never joined.** After the typed
  confirmation it answers "isn't a member of your company, so there was nothing to remove" and the invitation
  stays pending (expires 2026-12-20). The error is clear and recoverable, and the invitation expires on its own;
  the tool description promises to cancel invitations only for a member being removed. Logged for a later
  release rather than changed in this one.
- **F-3, async work reads as "running" at first.** Claude checked the import and the approval seconds after
  starting them and reported "running" or "awaiting approval"; Neon shows both finished moments later. The
  tools tell the model to check again; a client that does not retry just shows an older status.
- **F-4, client differences.** ChatGPT shows its own confirmation card before a write and then the server's
  confirmation; Claude shows the server's elicitation form directly. ChatGPT tends to retry a failed search on
  its own (row 3). Claude reused an earlier answer in row 3 ("answering the repeated question again").

## Claude Desktop

Claude Desktop uses the same account and the same `stockroom-step-18` connector as claude.ai. On 2026-12-18
the Desktop app kept showing "Try again" before any tool call, even after a restart. The server was healthy at
the same moment (`node scripts/smoke.ts --target production` passed 6 of 6, and claude.ai ran every row above),
so the failure was in the app, not the server. Claude was therefore tested in claude.ai; Desktop rows 1 and 5
(orders-table and order-form) are to be re-run when the app works.
