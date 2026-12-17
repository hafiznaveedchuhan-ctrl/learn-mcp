# Manual eval pass: ChatGPT (custom MCP server in ChatGPT Plugins)

How to fill this in: see [README.md](README.md#how-to-do-the-manual-pass). One new chat per prompt. Args ok: the arguments include the case's `expected_args` in `cases.json`. A tool in the case's `accept` list counts as a pass. Widget: `-` when none is expected.

- Client and version: ChatGPT (Plugins, custom MCP server), signed in as **Rosa** (admin of Rosa's company, shared tier)
- Date of first pass: 2026-12-18
- Date of final pass: 
- Server: https://learn-mcp-step-17.hafiznaveedchuhan.workers.dev/mcp

| # | Who | Prompt | Expected tool | Expected widget | First: tool called | First: args ok | First: widget shown | First: result | Final: tool called | Final: args ok | Final: widget shown | Final: result | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | staff | Show me our latest orders. | `list_orders` | orders-table | `list_orders` | yes | orders-table | Pass |  |  |  |  | gpt1.png, gpt2.png |
| 2 | staff | What has Ayesha General Store ordered from us recently? | `list_orders` | orders-table | `list_orders` | yes (customer) | orders-table | Pass |  |  |  |  | gpt3.png, gpt4.png; same chat as 1 |
| 3 | staff | Which orders included Basmati Rice 5kg? | `list_orders` | orders-table | `list_orders` | no: kept the customer filter from prompt 2 | orders-table | Fail |  |  |  |  | gpt5.png, gpt6.png; asked in the same chat, so ChatGPT added Ayesha General Store and found 2 orders instead of 21. Re-run in a new chat for the final column |
| 4 | manager | How did sales go month by month? | `get_sales_summary` | sales-chart | `get_sales_summary` | yes (by month) | sales-chart | Pass |  |  |  |  | gpt7.png to gpt9.png; same chat |
| 5 | manager | Which products bring in the most revenue? Show me a chart. | `get_sales_summary` | sales-chart |  |  |  |  |  |  |  |  |  |
| 6 | manager | Who are our best customers by sales? | `get_sales_summary` | sales-chart |  |  |  |  |  |  |  |  |  |
| 7 | manager | What is our average order value? | `answer_business_question` | - |  |  |  |  |  |  |  |  |  |
| 8 | manager | Break down revenue by product category. | `answer_business_question` | - |  |  |  |  |  |  |  |  |  |
| 9 | manager | Which customers haven't ordered anything lately? | `answer_business_question` | - |  |  |  |  |  |  |  |  |  |
| 10 | manager | Summarise November 2026 for me. | `answer_business_question` | - | `answer_business_question` | yes (month_summary, top_products_in_month) | - (none expected) | Pass |  |  |  |  | gpt10.png, gpt11.png; same chat |
| 11 | staff | How has the price of Black Tea 950g changed over time? | `answer_business_question` | - |  |  |  |  |  |  |  |  |  |
| 12 | staff | Do we sell anything for making chai at home? | `find_products` | - |  |  |  |  |  |  |  |  |  |
| 13 | staff | Can I give a new customer a discount on their first order? | `search_sales_policy` | - |  |  |  |  |  |  |  |  |  |
| 14 | staff | What is our returns policy for damaged goods? | `search_sales_policy` | - |  |  |  |  |  |  |  |  |  |
| 15 | staff | Create an order for ayesha@ayeshastore.example: 3 units of Chickpeas 1kg. | `create_order` | - |  |  |  |  |  |  |  |  |  |
| 16 | staff | Open the order form so I can enter a new order myself. | `open_order_form` | order-form |  |  |  |  |  |  |  |  |  |
| 17 | staff | Put 2 Black Tea 950g in my draft order. | `add_to_draft` | - |  |  |  |  |  |  |  |  |  |
| 18 | staff | What's in my draft order right now? | `view_draft` | - |  |  |  |  |  |  |  |  |  |
| 19 | staff | Send my draft order through. | `submit_draft` | - |  |  |  |  |  |  |  |  |  |
| 20 | staff | Throw away my draft, I want to start again. | `clear_draft` | - |  |  |  |  |  |  |  |  |  |
| 21 | manager | Prepare a sales report covering June 2026 to November 2026. | `generate_sales_report` | task-status |  |  |  |  |  |  |  |  |  |
| 22 | manager | Start the 2025 year-end sales report. | `start_sales_report` | - |  |  |  |  |  |  |  |  |  |
| 23 | manager | Is my sales report finished yet? | `get_report_status` | task-status |  |  |  |  |  |  |  |  |  |
| 24 | manager | What's new since this morning? Anything I should know about? | `list_recent_events` | - |  |  |  |  |  |  |  |  |  |
| 25 | manager | Who is on my team in Stockroom? | `list_company_members` | - |  |  |  |  |  |  |  |  |  |
| 26 | manager | Invite sara@example.com to our company as a member. | `invite_member` | - |  |  |  |  |  |  |  |  |  |
| 27 | manager | What currency and fiscal year are we set up with? | `get_company_settings` | - |  |  |  |  |  |  |  |  |  |
| 28 | manager | Change our monthly sales threshold to 500000. | `update_company_settings` | - |  |  |  |  |  |  |  |  |  |
| 29 | manager | Which companies do I belong to here? | `list_my_companies` | - |  |  |  |  |  |  |  |  |  |
| 30 | manager | How is my order import going? | `get_import_status` | - |  |  |  |  |  |  |  |  |  |

## Score

| Pass | First pass | Final |
| --- | --- | --- |
| Tool chosen right (of 30) |  |  |
| Widget right (of 9 with a widget) |  |  |

## What failed and what I changed

- 
