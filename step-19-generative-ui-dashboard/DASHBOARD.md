# Stockroom sales dashboard: design (step 19, README instruction 2)

## The brief

Stockroom's customers' managers don't want to learn a dashboard. They ask in plain language ("how did we do last
quarter?") and the model shows the right screen, filled with their company's live Neon data, in Claude and ChatGPT.
No menus: the request is the navigation.

## The design choice: approved parts, not open screens

Book lesson [20.10](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/screens-the-ai-designs/) names
three kinds of screen: **fixed**, **approved parts** and **open** (the model writes its own HTML). This server uses
**approved parts** for the managers' varied questions and keeps **fixed** screens for frequent, known work:

| Screen | Kind | Why |
| --- | --- | --- |
| Dashboard (`ui://stockroom/dashboard.html`) | Approved parts | Managers ask many different questions; the model chooses which approved blocks to combine |
| Orders table, sales chart, report card | Fixed (one per tool) | One clear job each; they stay as the simple answer to a simple question |
| Order form | Fixed | Clerks enter orders many times a day with the same fields; a predictable screen is faster (practice question 11) |

Open screens are not used: model-written HTML would be harder to keep safe (lesson 20.7).

## Architecture

```
user's words ──> model ──(chooses)──> tool + arguments          (skill: sales-dashboard, monthly-sales-review)
                                         │
                                         ▼
                  server: company ONLY from the verified token (forTenant), never from the arguments
                                         │  reads each piece from the store that holds it:
                                         │    Neon (sales, orders, imports)   - row-level security per company
                                         │    the user's Durable Object (draft order)
                                         │    the report Workflow (report runs)
                                         ▼
                  totals computed on the server ──> blocks[]  (checked against the Zod block schema)
                                         │
                                         ▼
          widget renders ONLY approved block types (kpi, table, chart, text); anything else falls back to text
```

- **Blocks.** `src/dashboard-schema.ts` defines the approved block types as one Zod discriminated union with length and
  row caps. The tool's `outputSchema` is that schema, so a block the library doesn't know can't leave the server
  (practice question 13). The widget checks the shape again and shows unknown blocks as plain text.
- **Who a click acts as.** A filter change in the dashboard calls the same tool through the host. The server still
  takes the company from the token, never from the widget (lesson 20.4, practice question 2).
- **What the model knows.** The model sees the tool result's text and structured content, not the pixels. When the
  user changes the period in the widget, the widget tells the host the new period as model context (lesson 20.8,
  practice question 15).
- **Untrusted text.** Customer and product names are rendered as React text, never as HTML (lesson 20.7, practice
  question 3).
- **Small payloads.** The server sends totals and at most a few rows per block, never every order (practice
  question 7).

## The widget library (instruction 3)

`widgets/src/lib/`, used by every widget:

| Component | Shows | Props (all share `title`, optional `subtitle`, and the company's currency) |
| --- | --- | --- |
| `KpiCard` | One number and its change against the previous period | `value`, `previous?`, `format` (money, count) |
| `DataTable` | Rows of labelled columns | `columns`, `rows` (capped) |
| `BarChart` | Bars by month, product or customer; forecast bars marked as estimates | `bars` (`label`, `value`, `estimate?`) |
| `ReportCard` | A report run's status and totals | the report status fields |
| `OrderForm` | The fixed order form | customers, products, max lines |
| `TextBlock` | A note, and the fallback for anything unknown | `text` |

All of them share the same theme (the host's style variables, light and dark) and one money and number formatter.

## New tools (instruction 4)

All read-only (`readOnlyHint: true`), `stockroom:read` scope, company from the token only, strict input schemas (an
`orgId` or any unknown argument is refused).

| Tool | Input | Output | Widget |
| --- | --- | --- | --- |
| `show_sales_dashboard` | `period` (this_month, last_month, this_quarter, last_quarter, this_year, last_year) or `from` + `to`; `sections` (1 to 4 of: kpis, trend, top_products, top_customers, recent_orders, draft, imports) | `blocks[]`, the period used | Dashboard |
| `compare_periods` | two named periods (or two ranges) | KPI blocks with the change | Dashboard |
| `get_sales_forecast` | `months_ahead` (1 to 6) | actual monthly bars plus forecast bars, labelled estimates, and the method | Dashboard |

Periods are calendar periods in UTC, and the text always states the exact dates used.

## Ten example intents

| # | The user says | Tool(s) the model calls | Skill | Widget(s) shown | Data from |
| --- | --- | --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `show_sales_dashboard` (last_quarter; kpis, trend, top_products, top_customers) | `sales-dashboard` | Dashboard: KPI cards, chart, tables | Neon |
| 2 | "Show me the sales forecast for the next quarter" | `get_sales_forecast` (months_ahead 3) | `sales-dashboard` | Dashboard: chart with estimate bars, KPI | Neon |
| 3 | "Compare this month with last month" | `compare_periods` | `sales-dashboard` | Dashboard: KPI cards with up or down change | Neon |
| 4 | "Who are our top 5 customers this year?" | `get_sales_summary` (by customer, limit 5) | n/a | Sales chart | Neon |
| 5 | "Show me Karachi Foods' orders in November" | `list_orders` (customer, from, to) | n/a | Orders table | Neon |
| 6 | "Prepare the monthly sales review for November" | `show_sales_dashboard` (custom range) + optional `list_orders` | `monthly-sales-review` | Dashboard, then orders table | Neon |
| 7 | "I want to place an order" | `open_order_form` | n/a | Order form (fixed) | Neon |
| 8 | "What's in my draft order?" | `show_sales_dashboard` (sections draft) or `view_draft` | `sales-dashboard` | Dashboard: draft table and total | Durable Object |
| 9 | "Show my pending imports and my draft order" | `show_sales_dashboard` (sections imports, draft) | `sales-dashboard` | Dashboard: imports table and draft table | Neon + Durable Object |
| 10 | "Make the year-end sales report" / "Is my report ready?" | `generate_sales_report` / `get_report_status` | n/a | Report card | Workflow |

The 20-prompt evaluation (instruction 5, `evals/dashboard-cases.json`) covers each intent at least once, plus
paraphrases, one prompt that should get no widget and one prompt run in both companies.

## Where a fixed screen is better

Recorded after the evaluation, in NOTES.md (instruction 6).
