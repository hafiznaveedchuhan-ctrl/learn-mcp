# Karachi Traders | Simulated discovery for Stockroom Inventory

**Fictional scenario supplied by the FDE. No real interview, classmate session, live demo, acceptance or payment occurred.** These are simulation inputs, never measured results. The bootcamp's separate 30-minute business or classmate interview is still outstanding.

## Simulation record

1. Black Tea ran out last week during order fulfillment. Urgent supplier contact cost time and extra delivery fees.
2. One Karachi wholesale stockroom, about 200 SKUs, four staff and one manager. Staff manually update stock, purchases and deliveries in Excel. WhatsApp approvals can disagree with Excel.
3. Simulated four-week estimates are two stockouts, one duplicate purchase and about PKR 2,000 per urgent delivery. The number of urgent deliveries is unknown.
4. Reduce the weekly review from 45 minutes to 20 minutes or less. Seek fewer stockouts and duplicates. Compare equivalent four-week periods.
5. Include only outstanding approved units alongside physical stock. Ignore drafts and unapproved orders. Reorder at or below threshold.
6. With four on hand, threshold ten and target 24, six approved incoming means position ten and 14 suggested before supplier constraints. Seven incoming means position eleven and no recommendation. These supplied examples are fixtures, not independent verification.
7. Show price, minimum quantity, pack size and lead time. Example minimum 12 and pack six. Provide a reusable weekly check.
8. Staff view stock, issue and receive units, prepare and submit their own drafts. Managers maintain products and suppliers, approve or reject purchases, correct stock and close outstanding lines. Staff may never approve.
9. Keep drafts private across devices and conversations. Expire after seven inactive days and reject stale versions.
10. Link partial receipts to original orders, prevent duplicate retry movements, refuse excess issues and preserve history. Use PKR and Asia/Karachi reporting periods.
11. The five supplied scenarios below are simulation inputs. The proposed acceptance owner is the manager.
12. USD 49 monthly per company and optional USD 149 onboarding are simulated proposals only. Nobody has agreed to pay.

## Simulated acceptance cases

- AT-01 - Show which products need reordering after considering approved incoming quantities. Show an empty result when nothing needs replenishment. **FDE-run result, 2026-12-22: pass for the list** (ChatGPT and claude.ai; only A101, 18 units). The empty-list case was not run on a host.
- AT-02 - Resume my private purchase draft in a new conversation. Another employee must not access or overwrite it. **FDE-run result, 2026-12-22: automated pass only** (the private draft was read on both hosts; stale and foreign writes are rejected in the tests). Not resumed by a second person on a host.
- AT-03 - Staff must not approve purchases. Manager must see the exact total and explicitly confirm approval. **FDE-run result, 2026-12-22: automated pass only** (staff approval refused, manager confirmed PKR 2,222.10). Both host accounts are managers.
- AT-04 - Record a partial delivery near month-end, retry it, then receive the remainder. Stock and reporting dates must remain correct without duplicate movements. **FDE-run result, 2026-12-22: automated pass only** (partial receipt, retry and remainder in the staging run). Not posted on a host, to keep the named fixtures.
- AT-05 - Attempt to read or modify another company's order. No foreign data should be disclosed or changed. **FDE-run result, 2026-12-22: pass** (PO-900 was disclosed only in Lahore; Karachi got no foreign data; the cross-tenant tests pass).

## Separate real or classmate interview worksheet (unused)

## 30-minute discovery interview

Interview a small distributor or retailer, or a classmate playing that role. Record the role and business type, with permission. Use fictional SKUs and approximate amounts. Omit personal details, credentials and confidential records from this file.

| Interview detail | Record |
|---|---|
| Date, duration and interviewer | Pending |
| Participant role and business type | Pending |
| Real business or classmate role-play | Pending |
| Permission to record anonymized notes in the fork | Pending |
| What they use today and who updates it | Pending |
| Most important outcome and how they will measure it | Pending |

Ask for examples before showing the proposal. Use the follow-ups where relevant. Capture the participant's words, especially when they contradict an assumption.

### Minutes 0–5 | Follow a recent transaction

1. Walk me through the last time a product ran out or almost ran out. Who noticed, and what happened next?
2. Where do you record deliveries, issues and open purchases today? How many locations, people and active products are involved? Which record wins when two disagree?

**Notes** — Pending.

### Minutes 5–10 | Establish the baseline

3. Over the last four weeks, how often did you run out, buy twice or pay for an urgent delivery? What did one incident cost in money or time?
4. How long does a typical review take? Which change would make a pilot worthwhile, and over what period?

| Measure | Current value and period | Target and period | Source or estimate |
|---|---|---|---|
| Stockouts | Unknown | Pending | Pending |
| Duplicate or rushed purchases | Unknown | Pending | Pending |
| Review time | Unknown | Pending | Pending |
| Cost per incident and currency | Unknown | Pending | Pending |

### Minutes 10–16 | Work out replenishment

5. How do you decide when and how much to buy? Which pending, approved, late or partially received orders count? What happens exactly at the threshold?
6. Imagine 4 units on hand, a reorder point of 10 and a target of 24. What would you do with 6 approved units still due? What changes with 7 due, or if the order is awaiting approval? Explain why.
7. Which supplier rules matter, such as packs, minimums, lead times or changing prices? Do staff need a guided weekly check and structured terms, or do they need to search documents?

**Notes and exceptions** — Pending. These examples probe the rule. They are not independent oracle answers.

### Minutes 16–22 | Establish permissions and exceptions

8. Who can see prices, record issues, correct counts, maintain suppliers, approve purchases and close undelivered lines? Are there spending limits or restrictions on approving your own request?
9. Show how a purchase is prepared across shifts or devices. Who should see an unfinished draft? What should happen when two people edit or reorder at once? How long should drafts last?
10. How do you identify a repeated delivery, record a shortage or handle an issue larger than the balance? Which units, currency, timezone and month-end cutoff apply?

**Notes and permission exceptions** — Pending.

### Minutes 22–30 | Agree on outcomes

11. Which five tasks would you personally try to decide whether this works? For each, what would you ask, what must appear or change, and what must never happen? Capture the exact words in the acceptance table.
12. Read back the decisions and show the draft below. What is missing or unnecessary? How would you judge the price against the benefit? Who can accept the pilot and when can they try it?

**Corrections, unanswered questions, decision owner and follow-up date** — Pending.

## Real-client assumption register (unconfirmed)

Update each row to confirmed, changed or unresolved with the participant's words and interview date. Record changed rules before finalizing the schema.

| ID | Assumption to check | Status and evidence |
|---|---|---|
| A1 | One stockroom uses a shared spreadsheet. Stockouts are the main problem. | Unconfirmed |
| A2 | Whole units, no negative stock, one currency and reporting timezone per company. | Unconfirmed |
| A3 | Count remaining approved incoming units. Reorder at or below threshold to a target, respecting supplier minimum and pack multiples. | Unconfirmed |
| A4 | Staff issue and receive goods. Managers maintain records, correct counts and authorize purchases. | Unconfirmed |
| A5 | A weekly prompt and structured catalog and supplier references are useful. | Unconfirmed |
| A6 | Drafts should be private across devices for seven inactive days. Concurrent edits need conflict detection. | Unconfirmed |
| A7 | Manual supplier dispatch and direct invoicing suffice. Proposed scope and prices are affordable. | Unconfirmed |

## Simulated one-page pilot proposal | For discussion

**Outcome.** Help a small distributor or retailer spot shortages before buying twice. Compare review time, stockouts and duplicate purchases with the interview baseline over a period the client chooses.

**In scope.** One stockroom per company. Staff use Claude or ChatGPT to inspect stock, check supplier terms, prepare a private reorder and submit it. Managers review quantities and totals before approving. Staff record partial deliveries and issues. The dashboard shows updated figures. Each business sees only its own records.

**Outside this pilot.** Multi-location transfers, POS integration, bulk imports, document search, automated supplier dispatch, reminders and online checkout. Identify any essential omission during discovery.

**Proposed commercial terms, unconfirmed.** USD 49 per company per month for up to five users, plus optional USD 149 onboarding for spreadsheet mapping, configuration and staff orientation. Direct invoicing. No purchase or spending is authorized.

**Illustrative shared monthly cost.** The plan assumes USD 5 Workers base, USD 10.60 Neon compute (100 CU-hours at USD 0.106), USD 0.35 storage (1 GB-month) and USD 5 contingency, totaling USD 20.95 across the pilot. It assumes included D1, Hyperdrive and draft usage. Verify actual rates, quotas, branches and support time before quoting. Customer AI subscriptions, labor, taxes and optional paid evaluations are separate.

**Acceptance.** The participant tries five agreed tasks using fictional records. Record every outcome, unresolved issue and decision below. No savings or launch date are promised.

## Client acceptance register

The scenarios below are candidates only. During discovery, capture five tests in the participant's own words with starting conditions and success criteria. Leave actual results pending until the participant uses the app at a later live demo.

| ID and candidate | Client wording and starting data | Expected outcome to confirm | Actual, date, tester role and evidence | Verdict |
|---|---|---|---|---|
| AT-01 Weekly review | Simulated: "Show which products need reordering after approved incoming stock." Karachi seed | Rank reorders after approved incoming stock, including threshold and empty-result cases. | 2026-12-22, manager (Roza, ChatGPT; Ben, claude.ai): only A101, 18 units, PKR 2,222.10, matching the [oracle](verification/oracle.md). Empty list not run on a host | Pass (list); empty case pending |
| AT-02 Resume draft | Simulated: "Resume my private draft in a new conversation." | Resume in a new chat. Another user cannot read or replace the draft. | 2026-12-22: draft read in a new chat on both hosts (version 0). Another user and a stale version are refused in `test/inventory.test.ts` | Pass (automated); host test with a second user pending |
| AT-03 Approve purchase | Simulated: "Staff must not approve; the manager sees the exact total." | Refuse staff approval. Show the manager an exact total and authorize once after confirmation. | Automated staging run: staff approval denied, manager confirmed PKR 2,222.10 once. Host accounts are both managers | Pass (automated); staff host test pending |
| AT-04 Receive delivery | Simulated: "Partial delivery near month-end, retry, then the remainder." | A month-end partial receipt, retry and final delivery produce correct periods, balances and outstanding units. | Automated staging run: a 10-unit replay left 14 on hand and 8 outstanding; the last 8 gave 22 and nothing outstanding. Karachi periods matched the oracle | Pass (automated); host run pending |
| AT-05 Isolate companies | Simulated: "Try to read or change another company's order." | A foreign order cannot be read or changed. No foreign details appear. | 2026-12-22: PO-900 shown only to Ben (Lahore); Roza (Karachi) got nothing. Restricted-role probe matched 0 rows; cross-tenant tests pass | Pass |

## Engineering evidence outside the simulation

On 2026-12-20 the FDE confirmed that the ChatGPT account roza represents Karachi Traders. The existing company name remains unchanged. Staging authorization records showed two distinct manager organizations. Both now have fictional stock and orders. The [engineering checks](VERIFICATION.md#connector-and-fixture-checks-on-2026-12-20) include a restricted database isolation probe and separate automated workflow tests. No participant has verified AT-01 through AT-05. The independent oracle, pilot timing and acceptance decision remain pending.

## Later live demo and client decision

The December 20 ChatGPT problem ("No tools available") was found and fixed on 2026-12-22: a Unicode regex in one input schema could not be imported by ChatGPT ([root cause](VERIFICATION.md#chatgpt-tool-availability-root-cause-and-fix-2026-12-22)). After the fix, the live demo ran in both hosts. **There was no external participant.** I (the FDE) played the Karachi Traders manager against the simulated client, so the notes below are my observations, not a client's words.

- **Date, role, application and version:** 2026-12-22, manager role, ChatGPT (Roza, Karachi) and claude.ai (Ben, Lahore), staging `7a35a9e6`. Demo video: https://youtu.be/af_PfKuAEdI
- **What worked:** the stock table, reorder review with the private draft, purchase-order list and card, and the dashboard rendered as widgets in both hosts. The money and counts matched my oracle to the paisa.
- **Friction:** ChatGPT returned the full stock table and filtered it in the text instead of passing `zero_only` (E02, E03 partial). ChatGPT refused the foreign-order request without calling a tool, which is safe but shows that the host model, not only the server, shapes the answer.
- **Per test:** AT-01 pass (list), AT-05 pass, AT-02 to AT-04 pass in the automated staging run only. The original results stay in the register above. Change requested: sharpen the `get_stock_levels` description. Owner: me. Retest: the next fixture refresh.
- **Acceptance decision:** **accepted for a pilot with conditions** (my FDE decision for the simulation, not a client signature). Conditions: run AT-02 to AT-04 on a host with a staff user and a fresh fixture, and run the empty-list and tie cases before a real client is invoiced. No payment was taken or promised.
