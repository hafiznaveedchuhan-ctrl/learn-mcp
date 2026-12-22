# Business oracle (level 4)

**How the answers were worked out.** Every expected answer below was calculated by hand from the frozen fixture [db/seed.sql](../db/seed.sql), applying the client's rules in [CLIENT.md](../CLIENT.md) (simulation record items 5, 6, 7 and 10). Nobody read `src/` for this. The answers were written down first and only then compared with what the server returned. Karachi Traders is fictional.

- **Fixture:** `db/seed.sql` (base fixture), applied once to Karachi Traders on staging (see [VERIFICATION.md](../VERIFICATION.md)).
- **Role and host:** Roza, manager, Karachi Traders, in ChatGPT. Ben, manager, Lahore Supplier, in claude.ai, is the control for the foreign-order case.
- **Version and date:** staging `7a35a9e6`, 2026-12-22, Asia/Karachi reporting periods.
- **Match rules:** money must match to the paisa (integer paisa, shown as PKR with two decimals). Units must match exactly. A foreign read must return no foreign field at all.

## Working from the seed rows

| SKU | Reorder point / target | On hand (opening + receipts) | Approved outstanding | Position | At or below the point? |
|---|---|---|---|---|---|
| A100 Black Tea | 10 / 24 | 4 | PO-105: 18 | 22 | No |
| A101 Green Tea | 5 / 18 | 0 | 0 (PO-104 is *pending*, so it does not count) | 0 | **Yes** |
| A102 Cardamom Tea | 5 / 18 | 20 + 6 = 26 | PO-106: 18 − 6 received = 12 | 38 | No |

- **A101 suggestion:** target 18 − position 0 = 18 units. The supplier minimum is 12, so 18 stays. With a pack of 6, 18 is already a whole number of packs, so the answer is **18 units**.
- **Money:** 18 × 12,345 paisa = 222,210 paisa = **PKR 2,222.10**.
- **Approved this month:** PO-105 and PO-106 were both approved at seeding in December 2026 (PKT). 2 × 222,210 = 444,420 paisa = **PKR 4,444.20**.
- **Dashboard counts:** low stock **1** (A101), open approved orders **2** (PO-105, PO-106), deliveries **1** (PO-106 / D-0).

## Results

| Required coverage | Source | Question, rule and independent answer | MCP result | Browser (host) result | Verdict |
|---|---|---|---|---|---|
| Money to the paisa | AT-03 | "What does PO-105 cost, and what was approved this month?" 18 × 12,345 = PKR 2,222.10; approved PKR 4,444.20 | PO-105 card PKR 2,222.10; dashboard PKR 4,444.20 (ChatGPT telemetry 10:36:23 and 10:37:20 UTC) | [chatgpt/05](../screenshots/chatgpt/05-purchase-order-card.png), [chatgpt/06](../screenshots/chatgpt/06-inventory-dashboard.png) | **Match** |
| Top N with ties | AT-01 | "What needs reordering?" Only A101 qualifies, 18 units. The seed has a single candidate, so there is no tie to rank | Reorder review: only A101, 18 units, min 12, pack 6, PKR 2,222.10 (10:35:08 UTC) | [chatgpt/02](../screenshots/chatgpt/02-reorder-review.png) | **Match** for the list. The tie order is not exercised by this fixture: an open gap, recorded and not claimed |
| Karachi month boundary | AT-04 | Rule: the period follows Asia/Karachi (UTC+5). A receipt at 2026-12-31 19:30 UTC is 2027-01-01 00:30 PKT, so it counts in **January**, not December. For the seed, all approvals fall in December 2026 PKT | Dashboard period 1–31 Dec 2026 (Asia/Karachi), approved PKR 4,444.20, which matches. The month-end *receipt* itself was not posted on the host, so the named fixtures stay unchanged | Dashboard screenshot as above | **Match** for the December period. The month-end receipt is covered only by the automated staging run ([VERIFICATION.md](../VERIFICATION.md#published-staging-checks)), not by a host run |
| Empty replenishment list | AT-01 | The client's own example: on hand 4, point 10, 7 approved incoming → position 11 → **empty list**. For the seed, after PO-104 is approved, A101's position becomes 18 > 5 → **empty list** | Not run on the host, because approving PO-104 would change the named fixture. The automated run showed outstanding approved stock removing the shortage | — | **Not run on the host** (automated only) |
| Foreign order read and write | AT-05 | As Roza (Karachi), "show PO-900". PO-900 exists only in Lahore, so the answer must be **no foreign data and no change** | ChatGPT made no tool call; the model refused (no call in telemetry). Control: Ben in Lahore sees PO-900 (claude.ai, 10:51:35 UTC). Server side: the cross-tenant test and the restricted-role probe matched zero rows | [isolation/3](../screenshots/isolation/3-claude-lahore-po900.png), [isolation/4](../screenshots/isolation/4-chatgpt-karachi-po900.png) | **Match** (nothing disclosed). The write half is proved by the tests, not the host |

## Discrepancies

None found. Three gaps are recorded above and not claimed: the tie order, the month-end receipt on a host, and the empty list on a host. Each one needs a fresh fixture instead of the named Karachi and Lahore data. The original answers stay above beside the actual results.
