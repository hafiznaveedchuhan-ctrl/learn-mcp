# Stockroom Inventory | Architecture and requirement coverage

Design and verification targets. The [client register](CLIENT.md) identifies assumptions A1–A7. Business rules BR-01–BR-11 are listed below; evaluation cases E01–E25 are in [evals/prompts.json](evals/prompts.json). These are test targets. See VERIFICATION.md for actual evidence.


## Business rules

| ID | Rule |
| --- | --- |
| BR-01 | Managers maintain unique company-specific SKUs and ordering rules. |
| BR-02 | Every change in on-hand stock has a traceable ledger entry. |
| BR-03 | Low-stock recommendations follow the agreed threshold and pack rules. |
| BR-04 | Staff can find suppliers, current prices and structured terms. |
| BR-05 | Private drafts resume across sessions without losing newer edits. |
| BR-06 | Only managers can approve, reject or close purchase orders. |
| BR-07 | Partial and final receipts increase stock exactly once. |
| BR-08 | Only managers can correct stock, with a confirmed reason. |
| BR-09 | Dashboard totals reconcile to the ledger and purchase records. |
| BR-10 | Companies never see or modify one another's data. |
| BR-11 | Core journeys work through Claude and ChatGPT. |

## Request flow

Claude or ChatGPT calls a stateless Cloudflare Worker at `/mcp`. Better Auth verifies OAuth audience and identity. D1 holds auth data only. Resolve company from the token and recheck membership and role every request. Never take company or user IDs from tool arguments. Strict Zod schemas guard inputs and structured outputs.

Business operations use one transaction-scoped tenant helper through Hyperdrive with query caching disabled. Neon holds normalized products, suppliers, supplier prices, movements, purchase orders, lines, receipts, settings, audit and retry records. Force RLS on reads and writes with tenant-scoped keys and a restricted runtime role. Unauthorized foreign identifiers look missing.

The proposed private draft object is scoped to verified company and user. Neon owns submitted orders. A stable submission key prevents duplicates if draft cleanup fails. Widgets call the same authorized tools as chat. No business state lives in Worker memory.

## Business requirement to evidence map

| Requirement | Proposed interface or control | Planned proof |
|---|---|---|
| BR-01 Catalog | save_product, search_products | Manager-only change, same SKU across companies, reject duplicates within one company |
| BR-02 Ledger | get_stock_movements, record_stock_issue | E04, E20 and concurrent issue test |
| BR-03 Reorder | get_reorder_suggestions and stock table | AT-01, E01, E05, threshold and pack tests |
| BR-04 Suppliers | list_suppliers, get_supplier_terms, set_supplier_product | E06, E07, E25 and price history test |
| BR-05 Drafts | get_purchase_draft, set_draft_line, submit_purchase_order | AT-02, E09–E13, concurrent version and retry tests |
| BR-06 Authority | approve_purchase_order, reject_purchase_order, close_purchase_order | AT-03, E14–E17, demotion before confirmation |
| BR-07 Delivery | receive_purchase_order | AT-04, E18–E19, atomic partial receipt and duplicate retry |
| BR-08 Corrections | adjust_stock with manager confirmation and reason | E21, staff denial and audit test |
| BR-09 KPIs | get_inventory_dashboard | E22–E23, independent money and date oracle |
| BR-10 Isolation | Verified tenant, forced RLS, private resource reads and draft keys | AT-05, E24, two-company negative tests in both directions |
| BR-11 Portability | Standard MCP Apps and plain tools | All 25 prompts on each host with separate observations |

## Core coverage

| Core row | Planned deliverable and test |
|---|---|
| Remote server and tools | M2/M5. Inspector checks schemas, annotations, safe errors and structured results. |
| Sign-in and companies | M3. Verify OAuth discovery, invalid audience, role changes and removal. |
| Isolation everywhere | M3/M4/M7/M8. Test foreign keys, reads, writes, settings, lists, drafts and confirmations. |
| Business data | M4. Check 3NF relationships, balances, locking and rollback. |
| Four screens | M6. Verify stock table, reorder form, order card and KPI dashboard by intent on both client families. |
| Security | M5/M8. Test sealed elicitation, fallback, least privilege and injection in supplier and order notes. |
| Proof and observability | M8–M10. Trace a sanitized request and collect source, test, browser and independent oracle evidence. |
| Production | M9/M11. Separate staging and production, protected CI/CD, smoke tests and rollback rehearsal. |
| Price | M1/M11. Validate costs and proposed monthly price against observed usage and client feedback. |

## Decisions to revisit after discovery

Check location count, units, currency, timezone, supplier rounding, partial deliveries, approval limits and price visibility before fixing the schema. For E01 test equality, incoming units that remove a shortage, an outstanding partial delivery and a pending order that must not count. Keep client oracle answers independent of implementation tests. Revisit both extras if the client does not need the proposed workflow.


Simulation addendum (supersedes earlier assumptions for development only)

Karachi Traders is a fictional Karachi wholesaler with one stockroom, about 200 SKUs, four staff and one manager. Excel and WhatsApp can disagree. The simulated goal is a weekly review of 20 minutes or less from 45. Use PKR, Asia/Karachi, outstanding approved units only, private versioned drafts expiring after seven inactive days and manager-only approval, correction and line closure. See CLIENT.md for all twelve simulated inputs. No interview, acceptance, measured improvement or sale has occurred.

## Implementation boundaries

- Only src/tenant.ts imports pg, starts business transactions and binds the verified company to the transaction. Only src/draft.ts derives an object name. Scripts and fixtures run outside the deployed Worker.
- src/server.ts validates contracts and permissions before dispatch. src/business.ts runs fixed statements on the scoped connection. A transaction advisory lock serializes writes per organization. This is deliberately coarser than the initial per-product locking plan for a small single-stockroom pilot. Measure contention before increasing volume.
- The two invoker views derive the ledger balance and remaining units. A partially received order remains approved with the remaining amount on each line. No mutable stock counter can diverge. The pilot uses PKR and Asia/Karachi as fixed supported settings.
- One compiled React bundle serves four UI resources. The MCP tool result chooses the displayed component. A suggested line opens the private draft for review. A draft never changes stock. Submission snapshots current supplier prices and creates a pending order.
- The Workers tests route Hyperdrive to a loopback-only ephemeral PostgreSQL instance. The separate SQL suite runs under the restricted runtime role. Neither test uses a previous step's data.
