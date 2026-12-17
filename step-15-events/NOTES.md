https://learn-mcp-step-15.hafiznaveedchuhan.workers.dev/mcp

# Step 15 notes: Events (order.created and sales.threshold_reached)

Live server: https://learn-mcp-step-15.hafiznaveedchuhan.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 2:30 · total 2:30   (2026-12-17, build, tests, deploy and live demo; the plan and code were started in an earlier session the same day)
Defence video (milestone 4): https://youtu.be/d-OGzKRP8e8

## What I built and how to run it

Until step 14, Stockroom's server only answered when it was asked. Stockroom's sales managers want to hear the moment something happens: a new order, or the month's sales passing the company's target. So in step 15 the server publishes two events through the **MCP Events extension** (`io.modelcontextprotocol/events`, Beta):

- **`order.created`**: one per order, fired by `create_order` and `submit_draft`. The payload is small on purpose: `order_number`, `order_date`, `total`, `currency` and the `customer` name, marked as data («like this»). No email, no address, no order lines.
- **`sales.threshold_reached`**: the month's sales reached the company's `sales_threshold` (company settings, 0 = off). It fires **at most once per month per company**, and its next step suggests a sales report.

How an event travels:

1. **Outbox in the same transaction.** `create_order` writes the order and its events into `event_outbox` inside ONE `forTenant()` transaction. If the order rolls back, no event exists (EV-3).
2. **Queue after commit.** After the commit, the event ids go to the `learn-mcp-step-15-events` queue, carrying the tenant envelope (company, user who caused it, request id), never the payload.
3. **Consumer as a service identity.** The consumer runs as `service:events`. It re-reads the event under row-level security for its own company, and re-checks **each subscriber** in D1 right before sending. A subscriber who was removed is dropped, and their subscriptions are deleted.
4. **Delivery per user.** Each user's webhook subscriptions live in their own `UserState` Durable Object. Delivery is signed (`webhook-id`, `webhook-timestamp`, `webhook-signature` v1 HMAC with a `whsec_` secret), recorded so a repeat message is not sent twice, and classified: 2xx delivered, 410/413/3xx rejected (and the subscription removed), anything else retried.

The protocol surface (`src/events-ext.ts`, the only file that knows the Events extension):
- `events/list`: both events, with delivery `["poll", "webhook"]` and their payload schemas.
- `events/poll`: a cursor-based read of the company's outbox (`cursor: null` means "from now").
- `events/subscribe` / `events/unsubscribe`: webhook only. HTTPS only; private and internal addresses refused (DNS checked through DNS over HTTPS); the URL must answer a verification challenge; at most 10 subscriptions per user; a TTL of 24 hours by default, 7 days at most.
- `events/stream` (push): always **Unsupported (-32026)**. See decision 2.
- **`list_recent_events`** (new tool, read-only, 28 tools in all): newest first, small pages with `next_cursor`, and a `next_steps` hint for each event (for a threshold, "start a sales report"). It works in every client, with or without the extension.

**Migration 0017:** `event_outbox` (sequence, event id, name, dedupe key, payload up to 2 KB, `caused_by`, `queued_at`, `published_at`, `UNIQUE (org_id, name, dedupe_key)`) and `event_subscribers` (the fan-out directory), both with FORCED row-level security; the connector role gets only the grants it needs.

Run it (from `step-15-events/`): `npm install`, `npm run typecheck`, `npm test`, `npm run dev`, `npm run deploy`.

### Resources (none shared with earlier steps)
| Resource | Name |
|---|---|
| Worker | `learn-mcp-step-15` |
| Queues | `learn-mcp-step-15-events` and `...-events-dlq` (new), `learn-mcp-step-15-order-imports` and `...-dlq` |
| Workflow | `learn-mcp-step-15-sales-report` |
| Durable Object | `UserState` (now also holds webhook subscriptions and deliveries) |
| D1 (auth) | `learn-mcp-step-15-auth` |
| KV (settings) | a new namespace for step 15 |
| Hyperdrive | one shared and one enterprise config for step 15 (query caching off) |
| Neon branch | `step-15` (from `step-14`), migration 0017 on `neondb` and `stockroom_enterprise` |

## My decisions

1. **Delivery: poll + webhook, plus a tool fallback.** Polling reads the outbox directly, so it is never late. Webhooks go through the queue. `list_recent_events` gives any client the same events as a normal tool.
2. **Push (`events/stream`) is Unsupported.** My server is a stateless Worker (`createMcpHandler`), with no long-lived connection to stream on. It answers -32026 with `{feature: "delivery", mode: "push"}`, so a client knows to poll or subscribe instead.
3. **Only real sales create `order.created`.** `create_order` and `submit_draft` emit it; a bulk import (step 12) emits none, because 500 imported old orders would flood every subscriber (EV-5).
4. **The threshold fires once per month, guaranteed by the database.** The dedupe key is the month (`YYYY-MM`) and the outbox has `UNIQUE (org_id, name, dedupe_key)`. A company's orders are already serialized by an advisory lock, so two orders at once can't both fire it (EV-4).
5. **Subscriptions per USER, in that user's Durable Object; the fan-out directory in Neon.** See the trade-off below.
6. **A change from my plan: no cron sweeper.** The plan had a cron every minute to re-send events whose queue message was lost. A cron every minute would keep Neon's compute awake all day and burn the free hours. Instead `requeueStale()` runs inside the next `create_order`/`submit_draft` transaction (events unpublished for over 1 minute and not queued in the last 5). Polling and `list_recent_events` read the outbox directly, so only webhook delivery can be late.
7. **Background work as a service identity, people re-checked.** The consumer acts as `service:events` with no user rights of its own, and re-checks each subscriber's membership in D1 just before sending to them (authority at run time).
8. **A small hand-written Events layer, the standard way.** SDK `@modelcontextprotocol/server` 2.4 has no Events module, so `src/events-ext.ts` declares the extension capability and registers the `events/*` methods with the SDK's own `setRequestHandler`, like `src/tasks.ts` in step 14. No client-only API.
9. **`compatibilityDate` stays 2026-12-04**: the test runtime rejects later dates (same as steps 13 and 14).

### Trade-off: a Durable Object per user, not per company
- **Per user (chosen):** a user's subscriptions, delivery log and rate of sending live together and are strongly consistent; one user's slow webhook never blocks a colleague's; removing a user deletes exactly their subscriptions. The cost: the consumer needs a directory (`event_subscribers` in Neon) to know which users to fan out to.
- **Per company:** one object would hold everyone's subscriptions, with no directory needed, but every delivery for the whole company would queue behind one object, and one bad webhook would slow all of them.

## Tenant isolation

- **Events never cross companies.** The outbox and the subscriber directory are under forced row-level security; `events/poll` and `list_recent_events` read only the caller's company; a cursor from another company is refused as InvalidParams (EV-6, EV-9, TE-1, in both directions).
- **The consumer can't be tricked by a message.** A queue message with another company's event id finds nothing under its own company's row-level security and delivers nothing (TE-2, calling the consumer directly).
- **Subscriptions belong to one user in one company.** The subscription id is a hash of company, user, URL and event, so the same URL subscribed in two companies gives two different ids, and unsubscribe from another company finds nothing (TE-3).
- **A removed user stops receiving.** A subscriber removed from the company gets no delivery, and their subscription rows are deleted (TE-4).
- **The company always comes from the verified token**, never from an argument; Durable Objects are named `org:<orgId>:user:<userId>` by the tenant helper.
- Details are in `TENANCY.md`, section "Step 15".

## Bugs the tests found (and how I fixed them)

1. **EV-2 saw two events where one was expected.** Since step 07, the test fixtures save a settings row with `sales_threshold = 100`, so one test order also crossed the threshold. The server was right; my test assumed the default (0). Fix: the events tests turn the threshold off with the real `update_company_settings` tool in `beforeAll`, and EV-4 sets its own line.
2. **EV-3 was racing the real queue.** The "no event after a rolled-back order" test compared whole outbox rows, but the real consumer published an earlier event in between, so `published` changed. Fix: compare which events exist (their ids), not their published flag.
3. **An old test still counted 27 tools.** `test/sales.test.ts` now expects 28, with `list_recent_events` read-only.
4. **The full suite run lost Neon connections under load.** 14 failures in the first full run were all "Connection terminated unexpectedly" or "could not read the sales database". The same 6 files then passed 50/50 on their own. None was a wrong answer or a leak.

## Tests

- **Full suite** (`npm test`, Workers runtime, Neon test branch): **53 test files, 381 tests**. First full run: 366 passed, 15 failed (1 real, 14 connection drops, see above). After the fix, the 6 affected files passed 50/50. `npm run typecheck`: exit 0.
- **New in step 15:**
  - `test/webhook.test.ts` (W-1 to W-8): URL rules (HTTPS, no private addresses), DNS check, `whsec_` secrets, signed headers, response classification, and that the test-only webhook hosts are absent from `cloudflare.config.ts`.
  - `test/events.test.ts` (EV-1 to EV-9): discover advertises Events next to Tasks; one order = one event in its transaction; rollback = no event; threshold once per month; `submit_draft` fires and imports don't; protocol errors (push -32026, unknown event -32023, bad arguments/cursor -32602); subscribe rules and refresh; a webhook received through the real queue, signed, and marked published; `list_recent_events` paging.
  - `test/tenancy/events.test.ts` (TE-1 to TE-4, 7 tests, both directions).
- **Updated guard tests:** tool lists (28), router, database isolation, data matrix and query checks now include `event_outbox` and `event_subscribers`.

## Client support (live, 2026-12-17)

**Client matrix** (https://modelcontextprotocol.io/extensions/client-matrix, checked 2026-12-17): Events shows **nothing for Claude** and **"Webhook" for ChatGPT**. Neither client polls or streams events on its own, so the demo uses `list_recent_events`, the fallback this step asks for.

Who used which client (checked in D1 afterwards): **ChatGPT** was signed in as **Ben, admin of Lahore Supplies** (enterprise tier, `stockroom_enterprise`) and **Claude** as **Rosa, admin of Karachi Traders** (shared tier, `neondb`), the other way round from my plan. Both companies have the same seeded data, so the demo is the same; isolation is what matters, and each event below exists only in its own company's database.

- **ChatGPT** (Ben, Lahore Supplies):
  - ChatGPT showed its own "Confirm & Create Order" card and then its "Allow ChatGPT to use Stockroom step-15?" permission box (Allow once). The confirmation is ChatGPT's, not my server's: `create_order` has no confirmation step.
  - `create_order` made **SO-2026-0101** (2 × Basmati Rice 5kg, 3,700). ChatGPT then called `list_recent_events` and showed the **`order.created`** event with id `a75acd6c-71b6-424e-9272-a1d431db5898`, order number and total matched.
  - Screenshots: `chatgpt.png` (the event received), `chatgpt-1-confirm-card.png`, `chatgpt-2-allow.png`, `chatgpt-3-order-created.png`, `chatgpt-4-event-received.png`.
- **Claude** (Rosa, Karachi Traders):
  - `create_order` made **SO-2026-0101** (3,700). Then `update_company_settings` set `sales_threshold` to 5,000 and a second order **SO-2026-0102** (3,700) took December to 7,400.
  - Claude itself named `sales.threshold_reached` but said it hadn't checked whether it fired. It did: the outbox check below shows it, once, with total 7,400. I did not ask Claude to call `list_recent_events` afterwards, so the Claude screenshots show the orders and the threshold being set, not the event list. The event list in a client is shown by ChatGPT (`chatgpt.png`), and Claude's support status is recorded above (no Events support on the client matrix), which is the exception the checklist allows.
  - Screenshots: `claude.png` (threshold set, the order that crossed it, Claude naming the event), `claude-1-order-created.png`, `claude-2-threshold-and-order.png`.
- **Checked afterwards in Neon** (as the owner, read-only):
  - Lahore Supplies (`stockroom_enterprise`): one `order.created` (SO-2026-0101), published.
  - Karachi Traders (`neondb`): `order.created` for SO-2026-0101 and SO-2026-0102, then **one** `sales.threshold_reached` (dedupe key `2026-12`, total 7,400), all published by the queue consumer.
- **First try (honest):** in both clients the model listed orders but stopped before `create_order` to ask for the customer's email (and ChatGPT for a confirmation), so no order and no event existed, and `list_recent_events` correctly showed 0 events. The second run put the email in the prompt. Screenshots: `claude-first-try-1..3.png`, `chatgpt-first-try-1..4.png`.

## Honest notes and gaps

- **No push.** A stateless Worker can't hold a stream open; clients poll, subscribe a webhook, or call `list_recent_events`.
- **A webhook can be late.** If a queue send is lost after the commit, the event waits until the next order in that company re-queues it. Polling and `list_recent_events` are never late.
- **The DNS check is not IP-pinned.** The URL's address is checked through DNS over HTTPS, then fetched; a host that changes its DNS between the two could slip through. Cloudflare's fetch can't connect to private addresses anyway, so this is defence in depth, not the only wall.
- **Webhook delivery was not shown live**: no client subscribes yet. It is proven by EV-7, EV-8 and the TE tests over real MCP calls and the real queue.
- The test log shows "uncaught" Workflow errors and pg "socket closed" lines; they come from tests that terminate or fail work on purpose.

## The four questions

1. **What does this step do, in two sentences?**
   It lets the server tell clients when something happens, through the MCP Events extension: `order.created` for every new order and `sales.threshold_reached` once a month when sales pass the company's target. Events are written in the same transaction as the order, delivered by polling, signed webhooks through a queue, or the `list_recent_events` tool for clients without the extension.
2. **One design decision I made, and why.**
   The outbox: events are written in the same database transaction as the order and sent to the queue only after the commit. An order that rolls back never announces itself, and an event whose send is lost is still in the outbox, where polling finds it and the next order re-queues it.
3. **One thing Claude proposed that was changed, and why.**
   The plan had a cron every minute to re-send lost events. We dropped it because it would keep Neon awake and burn the free compute hours; the re-queue now runs inside the next order's transaction instead.
4. **Where does the company identity come from, and which test proves isolation holds?**
   From the verified OAuth token, resolved once per request by the tenant module; the queue consumer takes the company only from the message envelope and re-checks it under row-level security. Proof: `test/tenancy/events.test.ts` TE-1 to TE-4, in both directions.

## Practice

Practice: 1 B, 2 A, 3 D, 4 C, 5 B, 6 A, 7 D, 8 C, 9 B, 10 D, 11 A, 12 B, 13 A, 14 C, 15 D

Honest note: I went through these with Claude and checked every letter against the answer key, so this line is not a closed-book score. Where my server already makes each answer true:
- **1 B, 13 A:** `order.created` carries the order number, date, total, currency and customer name (marked as data); no email, address or lines. A client calls `list_orders` for more.
- **2 A:** every event has a UUID `eventId`; webhook deliveries also carry a unique `webhook-id`, and the Durable Object records delivered ids so a repeat queue message is not sent twice.
- **3 D, 15 D:** events go into the outbox inside the order's transaction and to the queue only after the commit; `create_order` never waits for a webhook.
- **4 C, 9 B, 10 D:** poll and webhook from the extension, push answered as Unsupported, plus `list_recent_events`; tested with a test subscriber through the real queue (EV-8) and the fallback tool end to end (EV-9).
- **6 A, 12 B:** every queue message carries the tenant envelope, the consumer reads the event under its own company's row-level security (TE-2) and re-checks each subscriber in D1 before sending (TE-4).
- **8 C:** the month is the dedupe key under `UNIQUE (org_id, name, dedupe_key)`, so the threshold event exists once per month.
- **11 A:** subscriptions live in the user's `UserState` Durable Object, named `org:<orgId>:user:<userId>` by the tenant helper.
- **14 C:** deliveries are signed with HMAC (v1) using the subscriber's `whsec_` secret.
- **Question 15's text doesn't match its options:** the question asks about `tasks/cancel`, but the options and the key are about when to publish an event. I answered from the options (D).

## Reflection questions and answers

**Q: Why an outbox instead of sending the event straight from the tool?**
A: Sending first and saving second can announce an order that then rolls back; saving first and sending second can lose the event if the send fails. Writing the event in the order's own transaction makes "order saved" and "event exists" one fact; the queue send after it can be retried.

**Q: Why does the threshold fire only once a month, and what makes that true?**
A: A target crossed on the 5th shouldn't ping the manager on every order after it. The database guarantees it: the month is the dedupe key under a UNIQUE constraint, and a company's orders are serialized by an advisory lock.

**Q: Why is push Unsupported?**
A: My server is stateless: each request may run on a different Worker copy, and none stays open. Answering -32026 clearly is better than pretending, and polling, webhooks and `list_recent_events` cover the same need.

**Q: Why re-check each subscriber before sending, when they were checked at subscribe time?**
A: A subscription can live for days, and the person may be removed in that time. Rights checked at the start are old news; the consumer re-checks in D1 just before each delivery, and a removed user gets nothing (TE-4).

**Q: What stops a webhook URL from attacking my own network?**
A: HTTPS only, private and internal addresses refused after a DNS lookup, a verification challenge the URL must answer, redirects not followed, a 5-second timeout and at most 10 subscriptions per user.

**Q: What did I do when the clients didn't support Events?**
A: I checked the client matrix, kept a normal read-only tool (`list_recent_events`) with the same events and a next step for each, and wrote down exactly what each client did.

**Q: What did this step teach me about testing?**
A: My own tests can be wrong. Two failures were my assumptions (the fixture threshold and a race with the real queue), not server bugs; reading the fixture and the diff showed it before I changed any server code.

**Q: Why is the payload so small?**
A: An event goes to systems outside the server's tools and checks, and its text may be read by a model. So it says only what changed (order number, total, customer name marked as data) and the client asks a tool for the rest, with the usual tenant and role checks.

**Q: What did the live demo teach me?**
A: A working server is not a working demo. In the first try, both models stopped to ask for an email the list tool doesn't show, so nothing happened and `list_recent_events` correctly said 0. The server was right; the prompt was missing information. I checked the database before blaming the code, and the second run worked.

**Q: Why check the database after the demo instead of trusting the chat?**
A: The chat shows what the model said, not what happened. The outbox showed exactly one threshold event for Karachi Traders, each event published, and each company's events only in its own database, which also showed me the clients were signed in the other way round from my plan.

**Q: How would I explain Events to a client in one line?**
A: Instead of you asking "anything new?" all day, Stockroom tells you when an order arrives or your monthly target is hit.

## Reflection

- **What I learned:** An event is a promise that something really happened, so it must be born in the same transaction as the change and sent only after the commit (the outbox), and every copy must be safe to receive twice. Delivery is background work for a person, so the company travels with every message and each subscriber's right is re-checked at the moment of sending, not when they subscribed. A once-a-month alert is a database rule (a unique dedupe key), not a hope, and a client that doesn't support Events yet still gets the same events through a plain read-only tool.
- **What was hard, and how I got past it:** Two failing tests looked like server bugs but were my own test assumptions: an old fixture set a sales threshold, and a test raced the real queue consumer. Then 14 tests failed in the full run from lost Neon connections under load. I read the fixtures and the diffs before touching server code, re-ran the failing files alone (50/50 green), and only fixed the tests that were really wrong. In the live demo both models stopped for a missing email; I checked the outbox, found no order had been made, and re-ran with complete prompts.
- **What I will learn next on my own:** Security hardening for step 16: threat-modelling my own server, sealed confirmations through elicitation for destructive tools, and tightening webhook safety (pinning the checked IP address, so the DNS check and the fetch can't disagree). I will also watch the client matrix so I can test real webhook subscriptions the day Claude or ChatGPT can subscribe.
