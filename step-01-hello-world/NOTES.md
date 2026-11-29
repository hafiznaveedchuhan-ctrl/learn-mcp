Live MCP URL: https://learn-mcp-step-01.hafiznaveedchuhan.workers.dev/mcp

**Done when:** the live `/mcp` URL runs `greet` and `get_time` in both Claude and ChatGPT, the 20-concurrent-calls test passes, and the `step-01-done` tag is pushed to my fork.

# Step 01 notes: Hello World MCP server

## 1. What I built
- A remote MCP server on Cloudflare Workers (Worker `learn-mcp-step-01`), served over Streamable HTTP at `/mcp`.
- Two tools:
  - `greet`: takes a required `name` (1 to 100 characters) and returns "Hello, <name>! Welcome to Stockroom." as text plus `structuredContent`.
  - `get_time`: takes an optional IANA `timezone` (default `UTC`) and returns the current time. An unknown timezone returns a recoverable `isError` result instead of crashing.
- Served with Cloudflare's stateless `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`), not `McpAgent` (the bootcamp requires the stateless `createMcpHandler`).
- Stateless: the handler is created once at module level, but its factory `createServer()` builds a **new `McpServer` for every request**. Nothing about a request is kept in memory.

## 2. Run locally
```bash
cd step-01-hello-world
npm install
npm run dev        # wrangler dev, on http://localhost:8787
```
The MCP endpoint is `http://127.0.0.1:8787/mcp`. Any other path returns 404.

## 3. Test
**Automated:** `npm test` runs 5 Vitest tests inside the real Workers runtime.
- The main test sends **20 `greet` calls at the same time**, each with a different name (`user-0` to `user-19`). It checks that every response has the right `id`, its own name, and no other caller's name. That proves the server keeps no state between requests: if requests shared a server or memory, names would get crossed or calls would fail.
- The other tests check that `get_time` works for `Asia/Karachi`, defaults to UTC, returns `isError` for an unknown timezone, and that `greet` rejects an empty name.

`npm run typecheck` (`wrangler types && tsc`) also passes with no errors.

**Manual, with the MCP Inspector:**
1. `npm run dev`
2. `npx @modelcontextprotocol/inspector`
3. Transport: **Streamable HTTP**, URL: `http://127.0.0.1:8787/mcp`, then **Connect**.
4. **List Tools** shows `greet` and `get_time`, and I called each one.

## 4. Deploy
```bash
npx wrangler login
npm run deploy
```
Wrangler deploys the Worker `learn-mcp-step-01` to my own Cloudflare account. The URL at the top of this file is the deployed `/mcp` endpoint.

## 5. Client results
- **Claude (`claude.png`):** added as a custom connector. Claude called "Greet a person" (it passed `Naveed` as the name) and the current-time tool with `Asia/Karachi`, and showed both results.
- **ChatGPT (`chatgpt.png`):** on the **free plan**, the server was added as a custom MCP server and the plugin ran: the log shows "Welcomed Hafiz Naveed to Stockroom and checked Karachi time".
  - To be honest about the screenshot, ChatGPT **also searched the web** in the same answer.
  - The **clock card is ChatGPT's own widget, not something our server returns.** Our `get_time` only returns text and structured data, with no UI.
  - The extra line "Hope you're having a wonderful day!" was added by ChatGPT. Our `greet` returns only "Hello, <name>! Welcome to Stockroom."

## 6. What would break if `McpServer` were created once at module level
A Worker handles many requests at the same time in one copy (isolate). If every request shared one `McpServer`:
- One server can only be connected to one request at a time. The second request at the same moment would fail ("already connected"), or its answer could go back to the wrong caller.
- Anything stored on that server would leak from one request to the next. From step 4 on, when users sign in, that means one user could see another user's data.

Building a fresh server per request avoids all of this. The 20-concurrent-calls test exists to catch exactly this mistake.

## 7. Observation: protocol version
What I saw:
- MCP Inspector v2.13.0 showed **"MCP 2025-11-25 / LEGACY"**, while the bootcamp follows spec **2026-07-28**.
- The server still answered the Inspector: it listed both tools, and my calls to both returned results.
- My automated tests send 2026-07-28 requests (the `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method` and `Mcp-Name` headers, plus the `_meta` envelope), and they pass.

## Four questions

**1. What is the problem, and why does it matter?**
Stockroom's client staff still open a website, log in and pull reports by hand. The fix is a remote MCP server they can use from Claude or ChatGPT. This step builds only the basic pipe: a live server that a real client can reach and call.

**2. Who is it for?**
In the end, client staff like Rosa at Karachi Traders and Ben at Lahore Supplies. In this step, it is for me as Stockroom's FDE, to prove the server works, and for the grader.

**3. What is in and out of scope?**
In: two tools (`greet`, `get_time`), a stateless server, a local Inspector test, a deploy to my own Cloudflare account, and tests in Claude and ChatGPT.
Out: sign-in (step 04), storing any data (KV in step 02, Neon from step 05), and anything about companies.

**4. What does done look like? (Done when …)**
Done when the live `/mcp` URL runs both tools in Claude and ChatGPT, the 20-concurrent-calls test passes, and the `step-01-done` tag is pushed.

## Defence questions

**1. What does this step do, in two sentences?**
Step 01 builds a stateless remote MCP server on Cloudflare Workers that offers two tools, `greet` and `get_time`, at `/mcp`. The proof is the 20-concurrent-calls test, the local MCP Inspector test, and the tool-call lines in both Claude and ChatGPT.

**2. One design decision I made, and why.**
I build a new `McpServer` for every request instead of one shared server at module level. A Worker runs many requests at once, so a shared server would make Rosa's and Ben's requests collide: an "already connected" error, or one person's answer going to the other. Stateless means the server remembers nothing; anything that must be remembered goes to KV, D1 or Neon in later steps.

**3. One thing Claude proposed that I changed, and why.**
Claude's NOTES.md draft called `McpAgent` "deprecated". The bootcamp forbids `McpAgent`, but it never says it is deprecated, so I changed the wording to state the real reason: the bootcamp requires the stateless `createMcpHandler`. I also had Claude add the "Done when" line and the learning sections that the repo's method asks for.

**4. Where does the user/company identity come from, and which test proves isolation holds?**
In this step there is no sign-in, so there is no user or company identity yet. From step 04 it will come only from the verified sign-in token, never from a tool input. The isolation that exists now is between requests: each request gets its own server, and the 20-concurrent-calls test proves no caller sees another caller's name.

## What I learned

**What did Claude get wrong more than once?**
Nothing went wrong twice in this step. Once, Claude used the word "deprecated" for `McpAgent` without a source, and I removed it.

**What was my prompt missing?**
My first NOTES.md prompt did not include the repo method's rules (`docs/panaversity-ai-method.md`): the "Done when" line and the learning reflection. Also, the long plan was cut off in the terminal, so I had to open the plan file to review all of it.

**Which check caught a real problem?**
Reviewing GitHub Desktop's Changes list before committing. It showed that the TODO-MCP VS Code extension was adding its own files and editing `AGENTS.md` and `CLAUDE.md`. I discarded those changes and disabled the extension for this workspace only. The second time, Claude Code's `git status` check also caught it.