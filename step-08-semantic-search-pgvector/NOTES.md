https://learn-mcp-step-08.hafiznaveedchuhan.workers.dev/mcp

# Step 08 notes: semantic search with pgvector

## Live server and clients

- 401 check: an unauthenticated `POST /mcp` returns 401.
- Claude: Ben @ Lahore Supplies (enterprise tier, database `stockroom_enterprise`).
- ChatGPT: Rosa @ Karachi Traders (shared tier, database `neondb`).

| Test | Prompt | Ben (Claude) | Rosa (ChatGPT) |
|---|---|---|---|
| T4 | "What's the biggest discount I can give without asking anyone?" | 15% (discounts, line 1) | 10% (discounts, line 1) |
| T2 | "Do we deliver on Sundays?" | abstained | abstained |
| T3 | find_products, a product by meaning | Dishwash Liquid 750ml | not run in ChatGPT |

T4 is the same question with each company's own rule and its own citation.
Screenshots: `claude.png` and `chatgpt.png` in this folder.

## What was built

- **Migration 0009:** pgvector, plus the policy tables (`policy_documents`, `policy_passages`), with row-level security enabled and forced.
- **Migration 0010:** every vector records its embedding model. A document must name one, and a product embedding never comes without one.
- **Migration 0011:** two HNSW indexes with `vector_cosine_ops`, on `policy_passages.embedding` and `products.description_embedding`.
- **`src/embed.ts`:** bge-m3 (`@cf/baai/bge-m3`, 1,024 dimensions). It checks every vector: the right count, 1,024 numbers, all finite, not all zeros. It refuses empty texts before any model is called.
- **Test embedder guards:** the test embedder (`hash-bow-v1`) is used only when the `TEST_EMBEDDER` binding is set AND the code is a test build (`__TEST_BUILD__`, defined only by vitest.config.ts). Otherwise it throws. A missing AI binding also throws, and is never replaced by a fake embedder.
- **Embed script:** `scripts/embed.ts` / `scripts/embed-company.ts` (`npm run embed:dev`, `npm run embed:step-08`).
- **Three new tools (15 in total):**
  - `search_sales_policy`: cites the document and line, or abstains.
  - `find_products`: finds products by meaning.
  - `add_policy_document`: admin only; replaces a document atomically.
- **Identical abstain bytes:** `ABSTAIN_MESSAGE` and `NO_MATCH_MESSAGE` are fixed strings. Every abstention returns the same bytes, and the question is never echoed back.

## Retrieval eval

12 questions in `evals/retrieval.json` (K1–K6, L1–L6): 10 the policies answer, 2 they don't. "Found" means the expected passage is in the top 3 at or above the threshold.

| Embedder | Threshold | Found | Abstained |
|---|---|---|---|
| `@cf/baai/bge-m3` (step-08-dev) | 0.62 | 10/10 | 2/2 |
| `test-hash-bow-v1` (offline, CI) | 0.62 | 2/10 | 2/2 |

- **Sweep (bge-m3, 0.30 to 0.80):** found 10/10 at every threshold up to 0.65. Abstained 0/2 at 0.50, and 2/2 from 0.60.
- **Gap:** the highest off-topic top-1 score was 0.570 (K6), and the lowest right passage scored 0.669 (L4). 0.62 is the middle of the gap, with about 0.05 of margin on each side.
- **The CI baseline uses the test embedder:** it is a regression gate, not a quality number. The real numbers come from bge-m3.
- **CI:** `.github/workflows/step-08-retrieval.yml` runs `npm ci`, `npm run typecheck` and `npm run eval:retrieval:offline`, with no secrets.

CI run link: https://github.com/hafiznaveedchuhan-ctrl/learn-mcp/actions/runs/48276423881

## Words vs meaning

| Question | Meaning (bge-m3) | Words |
|---|---|---|
| "Saffron 10g" | Saffron 10g, 0.672 | Saffron 10g |
| "chickpeas 1 kg" | Chickpeas 1kg, 0.712 | Chickpeas 1kg |
| "water 1.5L x6" | Bottled Water 1.5L x6, 0.646 | Bottled Water 1.5L x6 |

- Meaning found all three, and words found the same three, so words added nothing. **I did not build hybrid search.**
- The water question is the closest call: 0.646 against a threshold of 0.62 leaves a margin of 0.026.

## EXPLAIN and HNSW

These were measured on step-08-dev, as the eval companies, in both databases. Each run was in a transaction that was rolled back. pgvector version: **0.8.7**.

**Before the index:**

| Database | Policy search | Product search |
|---|---|---|
| neondb | 4.330 ms | 7.008 ms |
| enterprise | 5.365 ms | 8.189 ms |

Plan: a Bitmap/Index Scan on the org_id primary key, then a top-N heapsort.

**After 0011, normal settings:** no HNSW. The plan was a seq scan plus a top-N sort.

| Database | Policy search | Product search |
|---|---|---|
| neondb | 0.223 ms | 0.150 ms |
| enterprise | 0.212 ms | 0.146 ms |

The speed-up came from a warm cache (shared hit instead of read), not from HNSW.

**Force-index demo** (`SET LOCAL enable_seqscan = off`, demo only, rolled back):
- With only `enable_seqscan = off`: the planner used the btree org_id indexes, still no HNSW.
- With `enable_seqscan = off` and `enable_sort = off`: "Index Scan using policy_passages_embedding_hnsw" and "Index Scan using products_description_embedding_hnsw" appeared in all four plans. The org_id filter was applied after the index scan.

| Database | Policy search | Product search |
|---|---|---|
| neondb | 0.168 ms | 0.146 ms |
| enterprise | 0.162 ms | 0.132 ms |

**Other measurements:**
- Planner cost: about 77.8 for the HNSW plan against about 10.7 for the exact plan.
- Index sizes: on policy_passages, 131,072 B (neondb, 15 rows) and 139,264 B (enterprise, 14 rows). On products, 98,304 B.
- The eval with HNSW present: found 10/10, abstained 2/2, no worse than the baseline.

**Why the queries can use HNSW:** both searches use `ORDER BY <distance> LIMIT` with no tie-breakers, so HNSW can supply the order.

**When HNSW matters:** an exact scan reads every row of the company, so its time grows with the number of rows per company. The index pays off once that scan's measured time exceeds the latency budget. At 11–15 rows per company it doesn't, and the planner rightly prefers the exact plan.

**Tenant caveat:**
- In each database, one HNSW index covers every company, and the org_id filter is applied after the index scan.
- With a big shared table, a small company could get fewer than 3 rows back.
- pgvector 0.8.7 has `hnsw.iterative_scan` for this. **Not turned on, not built.**
- Enterprise companies have their own database, so their own index.

## Cost per 1,000 passages

**Storage:**
- The vector, from pgvector's formula: 4 × 1,024 + 8 = 4,104 B.
- The text, measured: the 29 policy rules average 66.6 B (max 98). The 11 product descriptions average 76.0 B.
- That is about 4,171 B per passage, or **about 4.17 MB per 1,000 passages**.
- Neon Launch charges $0.35 per GB-month, so **about $0.0015 a month per 1,000 passages**. On the Free plan, the 1 GB cap allows at most about 240,000 passages (an upper limit). Source: https://neon.com/pricing

**Embedding (Workers AI, bge-m3):**
- 1,075 neurons per million tokens, at $0.011 per 1,000 neurons: **about $0.012 per million tokens**.
- 10,000 neurons a day are free, about 9.3 million tokens a day.
- Source: https://developers.cloudflare.com/workers-ai/platform/pricing/

**Not measured:** token counts per passage or question, row and page overhead, the primary-key index, and the HNSW index size per row.

## Tests

- **243/243 in 30 files** (814 s), full run on 2026-12-09 after the 0011 / HNSW changes. **Not re-run after 1dd7a74** (real resource ids and the deploy).
- What the cross-company tests prove:
  - **T5** (`test/tenancy/tools.test.ts`): search by meaning finds company A's own twin rows and never B's, even with the same sentences.
  - **S1/S2** (`test/search.test.ts`): the same discount question gives Karachi (shared) its own rule (discounts, line 1, 10 percent) and Lahore (enterprise) its own rule (15 percent).
  - **S4/S6:** a company with no policies or products, asking another company's text word for word, gets exactly the abstain or no-match bytes.
  - **S8:** a passage stored under another model is never returned.
  - **V2/V5** (`test/pgvector.test.ts`): the new tables have row-level security ENABLED and FORCED. As the connector with no company set, they show 0 rows.
  - **H-T1:** both databases have exactly the two HNSW indexes, with `vector_cosine_ops`.

## Commits

| Phase | Commit |
|---|---|
| A | 7f3d815 |
| B | 230395d |
| C | 56d0828 |
| D | 0497f8c |
| E | b6379bd |
| F | 54d5772 |
| G | 0c987b4 |
| H | 1dd7a74 |

## The four questions (my own words)

1. **What does this step do?**
   Rosa and Ben can now ask about their company's sales policies (discounts, returns, credit terms) in plain words, and the server finds the matching rule by meaning and cites its document and line. If no rule is close enough, it says the policies don't cover the question instead of guessing — and each company still sees only its own records.

2. **One design decision and why.**
   I set the threshold to 0.62 because the server should only answer when it is truly close to a real rule. I measured it with bge-m3: the highest off-topic score was 0.570 and the lowest correct one was 0.669, so 0.62 sits in the middle and gives 10/10 found and 2/2 abstained.

3. **One thing Claude proposed that I changed.**
   In Phase D I asked Claude Code to sort search results by distance only. It kept extra tie-breakers (document, line, name), which stop the HNSW index from supplying the order. I caught this in Phase H, had them removed, and the tests stayed green (23/23 on the affected files, 243/243 in the full run).

4. **Where the company comes from, and which test proves isolation.**
   The company comes only from the verified sign-in token: the server resolves the tenant, re-checks membership in D1 on every call, and runs every search inside forTenant, so forced row-level security hides other companies' rows. No tool accepts a company id. Test T5 in test/tenancy/tools.test.ts searches with the same sentences in both companies and never returns the other company's rows, in both directions; live, Ben got 15% and Rosa got 10% for the same question.

## Known gaps

- In the local MCP Inspector, sign-in stopped at `invalid_client: client not found` (a stale OAuth client), so the local Inspector check was not finished.
- Only 12 eval questions (10 answerable, 2 abstain).
- The water product question has a margin of only 0.026 above the threshold.
- Claude wrote the policies; I did not change them.
- At this size the planner does not pick HNSW unless forced (seqscan and sort turned off).

## Defence video

Project defence (step 08 milestone): https://youtu.be/UUtvRe_4P8c

## Reflection

- What I learned: a token shown in a screenshot is a leaked token and must be replaced, and a browser session can sign a client in as the wrong person.
- What was hard and how I got past it: most of this step felt manageable because the plan was clear and each phase was small; to avoid testing as the wrong person, I now check "which company am I working in?" before every live test.
- What I will learn next on my own: how to show this data as screens inside the chat, with MCP Apps widgets (step 09).

