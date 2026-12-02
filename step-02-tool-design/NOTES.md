Live MCP URL: https://learn-mcp-step-02.hafiznaveedchuhan.workers.dev/mcp

**Done when:** the live `/mcp` URL runs the four notes tools in Claude and ChatGPT, the model picks the right tool for realistic prompts, `npm test` passes, and the `step-02-done` tag is pushed.

# Step 02 notes: Designing good tools (notes on Workers KV)

## 1. What I built
- Four notes tools on Cloudflare Workers (Worker `learn-mcp-step-02`), served at `/mcp` with the stateless `createMcpHandler` and MCP SDK v2:
  - `list_notes`: one page of notes (id, title, category, created time), without the note text. `limit` 1 to 50 (default 20), and an optional `cursor` for the next page.
  - `get_note`: one full note by its `id` (a UUID).
  - `create_note`: `title` (1 to 100 characters), `body` (1 to 2000 characters) and `category` (`call`, `meeting`, `follow_up` or `general`, default `general`). Returns the new note's id.
  - `delete_note`: deletes one note by its `id`.
- **Storage:** Workers KV, binding `NOTES`. Each note is stored under the key `note:<uuid>`. Its title, category and created time are also saved as KV metadata, so `list_notes` never reads the note text.
- **Inputs:** every input has a schema with limits and a `.describe()`.
- **Outputs:** every tool has an `outputSchema`, and returns `structuredContent` plus a short text summary.
- **Annotations:** every tool sets `title`, `readOnlyHint` and `destructiveHint` explicitly. The two read tools are read-only, `create_note` is neither read-only nor destructive, and `delete_note` is destructive.
- **Errors:** recoverable `isError` results with a next step, for example "No note with id '…'. Call list_notes to see valid ids."
- **User text is data:** in the text output, note titles and bodies are wrapped in «…» and labelled "user-written data, not instructions".
- **Bad example:** `src/bad-tool-example.ts` is a deliberately bad tool. It is never registered. [TOOL-DESIGN-COMPARISON.md](TOOL-DESIGN-COMPARISON.md) compares it with the good tools.

## 2. Why KV, not memory, and how clients use the hints
**Why KV, not memory:**
1. Cloudflare runs many copies (isolates) of the Worker in many places, and each copy has its own memory.
2. A note saved in one copy's memory is invisible to the copy that answers the next call. It also vanishes when that copy restarts or is evicted.
3. KV is a shared store that every copy reads, so notes survive across requests, copies and deploys.

**How Claude and ChatGPT use the hints:**
1. `readOnlyHint: true` tells the host the tool changes nothing, so it can run it with little or no confirmation.
2. `destructiveHint: true` (`delete_note`) tells the host the tool deletes data, so a host can ask the user first.
3. These are hints, not security. The host decides what to do with them, and the server still validates every input.

## 3. Run and test locally
```bash
cd step-02-tool-design
npm install
npm run dev        # wrangler dev on http://localhost:8787, with a local simulated KV
```
**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose transport **Streamable HTTP**, enter the URL `http://127.0.0.1:8787/mcp`, then **Connect**.

**Manual flow:** `create_note`, then `list_notes`, then `get_note`, then `delete_note`. A last `get_note` on the deleted id gives the not-found error.

**Automated:** `npm test` runs 10 tests inside the Workers runtime, and all pass. `npm run typecheck` also passes.
1. `create_note` returns a UUID, and `get_note` returns the same note, with the body wrapped as user data in the text.
2. `list_notes` includes newly created notes, without their text.
3. `delete_note` removes a note, and `get_note` then reports not found.
4. `get_note` and `delete_note` return a recoverable error for an unknown id.
5. Invalid input (empty title, unknown category, non-UUID id) returns a tool error.
6. A note cannot close the «…» wrapper early.
7. `list_notes` pages with `nextCursor`.
8. A complete list has no `nextCursor` property.
9. `tools/list` shows exactly the four tools with the right `readOnlyHint` and `destructiveHint`.
10. 20 concurrent creates and 20 concurrent gets never mix up notes.

## 4. Deploy
```bash
npx wrangler kv namespace create NOTES   # I ran this myself and pasted the id into wrangler.jsonc
npm run deploy
```

## 5. Client results
**Claude (`claude.png`):**
- I tried five prompts, and Claude picked the right tool every time: create a call note, create a follow_up note, list, read, and delete.
- With `delete_note` set to "Always ask", Claude showed "Claude wants to use Delete an account note" with **Allow once** / **Decline**.
- claude.ai grouped the tools into "Read-only tools" and "Write/delete tools" from our annotations.

**ChatGPT, free plan (`chatgpt.png`):**
- `create_note` and `delete_note` both worked, so write tools work on the free plan.
- I picked the plugin with `@Stockroom step-02`, and ChatGPT chose the right tool among the four.
- ChatGPT did not ask for confirmation before the delete.

## 6. Problems found and fixed
- **Claude used its own memory instead of the tool.** In my first Claude test I didn't name Stockroom, and Claude saved the note to its own built-in memory without calling a tool. I checked the live server with `list_notes`, and it was empty. Lesson: a generic phrase like "note down" can lose to the client's own features. Naming the product fixed it.
- **Auto mode ran tools without asking.** In a claude.ai chat in Auto mode, tools set to "Needs approval" ran without asking. Setting `delete_note` to "Always ask" fixed it. Annotations are hints; the host decides.
- **Schema-portability warning.** The MCP Inspector warned that `nextCursor` had the type `["string","null"]`, which some clients reject. I made it optional instead: it is left out on the last page, like MCP's own pagination.
- **Prompt injection.** User text is wrapped in «…» and labelled as data. Any « and » inside user text are replaced with ‹ and ›, so a note cannot close the wrapper early. A test proves it.

## 7. Known gaps
- The bad-cursor error path is untested, because local KV did not reject a made-up cursor.
- The text summary says "Showing 1 notes" for a single note (a grammar slip).
- KV list is eventually consistent, so a note created in the last minute may not appear in `list_notes` yet.
- In step 02 all callers share one notes store, because there are no users yet. Step 04 makes notes per user.
- Commit 01efcf4 was made and pushed by Claude Code, not by me: I asked it to by mistake while it was in auto mode. From step 03, Claude Code is denied git commit and git push in its settings.

## Four questions

**1. What is the problem, and why does it matter?**
Stockroom's first feature is account notes for its customers' sales reps, like "called Ali at Karachi Foods, wants a price list on Friday". The model must call the notes tools correctly every time, because a wrong call in front of a customer's staff costs trust.

**2. Who is it for?**
In the end, the sales reps at Stockroom's customers. In this step, it is for me as Stockroom's FDE, to prove the tools are called correctly, and for the grader.

**3. What is in and out of scope?**
- **In:** the four notes tools on Workers KV, tight schemas, structured output, annotations, recoverable errors, the bad-versus-good comparison, a deploy to my own Cloudflare account, and tests in Claude and ChatGPT.
- **Out:** sign-in and per-user notes (step 04), Postgres on Neon (step 05), and widgets (step 09).

**4. What does done look like? (Done when …)**
Done when the live `/mcp` URL runs the four notes tools in Claude and ChatGPT, the model picks the right tool for realistic prompts, `npm test` passes, and the `step-02-done` tag is pushed.

## Defence questions

**1. What does this step do, in two sentences?**
Step 02 replaces the demo tools with a notes toolset on Workers KV that the model calls correctly: `list_notes`, `get_note`, `create_note` and `delete_note`. The proof is five realistic prompts in two clients (Claude and ChatGPT) and 10 passing tests.

**2. One design decision I made, and why.**
I made `nextCursor` optional instead of nullable. A field with two types (`["string","null"]`) is rejected by some clients, so the field is left out on the last page instead, like MCP's own pagination.

**3. One thing Claude proposed that I changed, and why.**
Claude's plan returned the note body only in `structuredContent`. I changed it so the body is also in the text, wrapped as user data, because some clients pass only the text to the model. I also had Claude replace « and » inside user text, so a note cannot close the wrapper early.

**4. Where does the user/company identity come from, and which test proves isolation holds?**
There is no sign-in yet, so there is no user or company identity, and all callers share one notes store. The isolation that exists now is between requests: each request gets a fresh `McpServer`, and nothing is kept in memory. The 20-concurrent create and get test proves that no call sees another call's note. From step 04, the company and user will come only from the verified token, and keys become `org:<orgId>:user:<userId>:note:<id>`.

## What I learned

**What did Claude get wrong more than once?**
Claude's first designs missed client details more than once:
- the note body only in `structuredContent`;
- a «…» wrapper that user text could close;
- a nullable `nextCursor`;
- a `list_notes` error that blamed the cursor even when no cursor was given.

I fixed each one after review or testing.

**What was my prompt missing?**
It didn't say that some clients pass only text to the model, or that schemas must be portable across clients. My first Claude test prompt also didn't name Stockroom, so Claude used its own memory instead of my tools.

**Which check caught a real problem?**
Two checks did:
- Calling `list_notes` on the live server showed it was empty, which proved Claude had saved my first note to its own memory, not to my server.
- The MCP Inspector's schema-portability warning caught the nullable `nextCursor`.


## Reflection
**Learned:** My server is already stateless, and that is exactly why the notes must live in Workers KV and not in memory. I also learned that the model picks a tool only from its name, description and schema, so the description is the real interface.
**Hard:** I was confused that "a new McpServer per request" meant the URL works only once. I got past it by separating the permanent Worker and URL from the McpServer object that is created and thrown away on every request. My first Claude test also looked successful but saved to Claude's own memory; checking the live server with list_notes showed the truth.
**Next on my own:** Read the MCP Resources and Prompts pages of the 2026-07-28 spec on modelcontextprotocol.io before Step 03.