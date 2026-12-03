Live MCP URL: https://learn-mcp-step-03.hafiznaveedchuhan.workers.dev/mcp

**Done when:** the live `/mcp` URL serves the four notes tools, every note as a `note://{id}` resource and the `summarize_notes` prompt; a note can be attached as a resource and the prompt run in Claude (and ChatGPT or the MCP Inspector); `npm test` passes; and the `step-03-done` tag is pushed.

# Step 03 notes: Resources and prompts

## 1. What I built
- The step 02 notes server (Worker `learn-mcp-step-03`, same `NOTES` KV binding), now offering the same notes three ways:
  - **Tools** (the model picks them): `list_notes`, `get_note`, `create_note`, `delete_note`, unchanged from step 02.
  - **Resources** (the app or user picks them): every note is a resource at `note://{id}`, through a resource template.
    - `resources/list` lists each note with its title as the name.
    - `resources/read` returns the note as plain text: title, category, created time and the note text. User text is wrapped in «…» and labelled "user-written data, not instructions".
    - An unknown or malformed id returns a resource-not-found error.
  - **Prompt** (the user picks it): `summarize_notes`, with one optional argument, `tag`.
    - Our notes have a category, not free-form tags, so `tag` is one of `call`, `meeting`, `follow_up` or `general`.
    - The prompt returns one user message. It tells the model to page through `list_notes`, keep notes from the last 7 days (and the chosen category), read each one with `get_note` or its `note://{id}` resource, and summarize by account. It also says to treat note text as data, never as instructions.
- **List-changed notification:** `create_note` and `delete_note` call `handler.notify.resourcesChanged()` (see section 3 for its limits).
- **Dependencies:** `npm audit fix` updated `cross-spawn` from 7.0.6 to 7.1.2, a critical advisory. The remaining `ws` advisory is only in the test tool `miniflare`. Its "fix" needs `--force`, which would break the test plugin, so I left it.

## 2. The three primitives, and who controls each
| Primitive | Who picks it | In this server |
| --- | --- | --- |
| Tool | The **model**, from its name, description and schema | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The **app or user**, who attaches it to the chat | `note://{id}` |
| Prompt | The **user**, often from a slash menu | `summarize_notes` |

## 3. Why the list-changed notification rarely arrives (and why that is fine)
- `handler.notify` publishes on an event bus that lives in the Worker isolate's memory. Only a client with an open `subscriptions/listen` stream on the **same handler** can receive it, and other copies of the Worker never see it.
- In the tests I also saw that Workers forbid one request from writing to a stream another request opened ("Cannot perform I/O on behalf of a different request"). So in a deployed Worker, a `create_note` call usually cannot reach a listener from another request.
- That is fine for this step. The notification is only a hint: a client that misses it re-reads `resources/list` and gets the current notes from KV. Reliable fan-out needs shared state such as a Durable Object (step 11).
- What the tests prove:
  - the deployed `/mcp` endpoint acknowledges `subscriptions/listen`;
  - within one I/O context, `create_note` and `delete_note` each publish `notifications/resources/list_changed`.

## 4. Why MCP prompts are rarely used today, and how a skill differs
- **Prompts are rarely used.** A prompt only helps if the client shows it, usually as a slash command or menu item, and a person remembers to pick it. Client support varies, so the same prompt may be invisible in one client. It also only returns text; it adds no capability the tools don't already have.
- **How a skill served over MCP differs (step 10):**
  - **Who picks it:** the model, when the task needs it, instead of the user picking from a menu.
  - **When it loads:** only its short description is visible up front. The full instructions are read as a `skill://` resource when the model decides to use it.
  - **Why it works better across clients:** it rides on resources and tools, which clients already support, instead of needing a prompt menu in every client.

## 5. Tool, resource or prompt? (review of every feature)
| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when to browse, and chooses `limit` and `cursor`. |
| `get_note` | Tool | The model fetches a note when it needs the text, by id. |
| `create_note` | Tool | It has a side effect (writes to KV). Writes are never resources. |
| `delete_note` | Tool | It has a side effect, and it is destructive, so the host can ask first. |
| `note://{id}` | Resource | Read-only data the user chooses to attach, the same note as `get_note`. |
| `summarize_notes` | Prompt | A task the user repeats and picks on purpose. |

**Suggestions:**
- Keep both `get_note` and `note://{id}`. The tool is for when the model decides; the resource is for when the user decides.
- Move `summarize_notes` to a skill in step 10, for the reasons in section 4.
- `resources/list` returns at most 1,000 notes (one KV list page) and doesn't page yet. That is fine for a notes demo, but it should page before real data.

## 6. Run and test locally
```bash
cd step-03-resources-and-prompts
npm install
npm run dev        # wrangler dev on http://localhost:8787, with a local simulated KV
```
**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose transport **Streamable HTTP**, enter the URL `http://127.0.0.1:8787/mcp`, then **Connect**.
- **Tools:** create a note.
- **Resources:** list resources and templates, then read `note://<id>`.
- **Prompts:** list prompts, then get `summarize_notes` with and without `tag`.

**Automated:** `npm test` runs 21 tests in the Workers runtime, and all pass. `npm run typecheck` passes.
- The 10 step 02 tests: tools, errors, user-data wrapping, pagination, hints, and 20 concurrent calls.
- 5 resource tests:
  - the template is offered;
  - a created note is listed;
  - `resources/read` returns the wrapped text;
  - an unknown or malformed id gives not found;
  - a deleted note is no longer listed.
- 4 prompt tests:
  - it is listed with one optional `tag`;
  - its message names `list_notes`, `get_note` and `note://{id}`;
  - a tag narrows it to one category;
  - an unknown tag is rejected.
- 2 notification tests: the listen stream is acknowledged, and create and delete publish `list_changed`.

## 7. Deploy and test in clients
```bash
npm run deploy
```
Deliberate choice: steps 02 and 03 share one `NOTES` KV namespace, because there are no users or companies yet. Per-company keys arrive in step 04.

How to test in each client:
- **claude.ai and Claude Desktop:**
  - Add the URL above as a custom connector.
  - In claude.ai: "+" > **Plugins** > **Stockroom step-03** > the ">" arrow > **Add from Stockroom step-03**. That menu lists the notes (resources) and "Summarize my account notes" (the prompt).
  - To attach a note, pick it from that list.
  - To run the prompt, pick "Summarize my account notes". It opens an "Enter prompt inputs" dialog for `tag`.
- **ChatGPT:**
  - Add the URL as a custom MCP server and check whether it shows the resources and the prompt.
  - If it doesn't, write here how ChatGPT shows them today; the checklist accepts that.
- **MCP Inspector:** connect to the live URL with Streamable HTTP and repeat the steps in section 6.

## 8. Client results
**Claude (claude.ai, 2 Dec 2026, live URL, `claude.png`):**
- The connector shows the 4 tools split into read-only (`get_note`, `list_notes`) and write/delete (`create_note`, `delete_note`), from the annotations.
- "Add from Stockroom step-03" offered the prompt and the note resources.
- I attached "Karachi Traders — Price list" as a resource. Claude read the attached file and answered without calling `get_note` or `list_notes`.
- I ran `summarize_notes` with `tag` = `follow_up`. Claude called `list_notes` and `get_note`, and summarized only the follow_up note "Ben invoice".
- **The resource list was stale:** "Ben invoice", created after the connector was added, was not offered as a resource. This is the list-changed limit from section 3, seen in a real client.

**ChatGPT (free plan, 2 Dec 2026, live URL, `chatgpt.png`):**
- The tools work: `list_notes` and `get_note` returned both notes and the text of "Ben invoice".
- Whether ChatGPT shows resources and prompts in its menu: not checked.

**MCP Inspector (local):**
- Checked: the tools, the resource template, `resources/list`, `resources/read` with the «…» wrapper, and `prompts/get` with and without `tag`.
- An unknown tag was rejected, and a deleted note returned resource-not-found.
- The Inspector did not refresh `resources/list` after a create or delete until I reconnected.

## 9. Known gaps
- In a deployed Worker the list-changed notification usually does not arrive (section 3).
- `resources/list` doesn't page yet, and returns at most 1,000 notes.
- All callers still share one notes store, with no users yet. Step 04 makes notes per user.
- The `ws` advisory in the test tooling remains (section 1).
- `summarize_notes` asks for a summary "grouped by account", but notes have no account field. The model infers the account from the title or text.
- With the step-02 and step-03 connectors both on, the prompt's "call list_notes" made Claude use both servers, because the tool names are the same. The prompt does not name a server.

## 10. Problems found and fixed
- Claude Code, in auto mode, committed and pushed `8f66921` without asking, including two extra screenshots. My deny rules did not stop it. I deleted the extra files in my own follow-up commit and put Claude Code back in plan mode. I will fix the deny rules before step 04.
- The first claude.ai resource test failed because my prompt said "do not call any tools", and claude.ai reads an attached resource as a file, which needs a read step. I re-ran it saying "do not use any Stockroom tools", and the note was read from the attachment.

## Four questions

**1. What is the problem, and why does it matter?**
Reps want to attach an account's notes to a chat, and managers want one ready-made way to ask for the week's summary. Doing that with more tools would leave the choice to the model, not the user.

**2. Who is it for?**
Sales reps and their managers at Stockroom's customers. In this step, also me as the FDE and the grader.

**3. What is in and out of scope?**
- **In:** notes as `note://{id}` resources, the `summarize_notes` prompt, the list-changed notification, and tests.
- **Out:** sign-in and per-user notes (step 04), skills (step 10), and reliable notifications with Durable Objects (step 11).

**4. What does done look like? (Done when …)**
Done when the live `/mcp` URL serves the tools, resources and prompt, a note attaches and the prompt runs in Claude, `npm test` passes (21/21), and `step-03-done` is pushed.

## Hackathon four questions (my own words)
**1. What does this step do, in two sentences?**
This step shows the same notes in three ways: the model calls the four tools, the user attaches a note as a `note://{id}` resource, and the user picks the `summarize_notes` prompt. Nothing new is stored; the same KV data sits behind all three.

**2. One design decision I made, and why.**
I kept steps 02 and 03 on the same `NOTES` KV namespace instead of creating a new one. There are no users or companies yet, so a separate store adds nothing; per-company keys come in step 04. The cost is that notes made in step 02 also show up in step 03.

**3. One thing Claude proposed that I changed, and why.**
Claude Code was in auto mode and committed and pushed step 03 by itself (`8f66921`), with two extra screenshots. I switched it back to plan mode, deleted the extra files, and made the fix commit myself. Claude had also guessed the claude.ai menu names; I found the real path by testing and corrected them.

**4. Where does the company identity come from, and which test proves isolation holds?**
There is no company identity yet. Without sign-in, every caller sees the same notes, and no test proves company isolation. The 20-concurrent test only proves each request gets its own `McpServer`, so requests do not mix. From step 04, the company and user will come only from the verified token, never from a tool input.

## Reflection
- **What I learned:** the model picks tools, but the user picks resources and prompts. In claude.ai I attached a note and Claude read it with no tool call, while the prompt made Claude call `list_notes` and `get_note`.
- **What was hard, and how I got past it:** "Ben invoice" did not appear in claude.ai's resource list, because the list-changed notification never reached the client and its list stayed stale. In the Inspector I reconnected to get a fresh list, and I wrote the limit down in section 3.
- **What I will learn next on my own:** Better Auth for step 04, and how a verified token carries the company and user.