# Evals: does the model pick the right tool?

Tests check that the code is right. Evals check that the **model** picks the right tool, with the right arguments, and shows the right widget, when a real sales manager or staff member asks in plain words. A reworded tool description can break this without breaking a single test.

## What is in this folder

| File | What it is |
| --- | --- |
| `cases.json` | The 30 prompts (21 read-only, 9 writes), each with the persona, the expected tool, the arguments it must include, the expected widget and the other tools we accept |
| `results-claude.md` | Manual pass in claude.ai or Claude Desktop: first pass and final, per prompt |
| `results-chatgpt.md` | The same manual pass in ChatGPT (custom MCP server in ChatGPT Plugins) |
| `results-api.md` | Written by `npm run evals` when it runs (only with a Claude API key) |
| `retrieval.json`, `baseline.json` | The step 8 retrieval question set and its baseline (unchanged) |

## The automated run: `npm run evals`

`scripts/evals.ts` has two parts:

1. **Choice-only.** Reads the tool definitions from the staging server's `tools/list`, sends each prompt to the Claude API with those definitions, and scores the `tool_use` block Claude returns (tool name and arguments). Nothing runs.
2. **MCP connector.** Only the read-only prompts, with the staging server attached through the Claude API's MCP connector. The API really calls the tools; write tools are left out of the toolset, so nothing changes. The API returns no widgets, so widgets are checked in the manual pass.

```bash
npm run evals                     # both parts
npm run evals -- --choice-only    # part 1 only
npm run evals -- --connector      # part 2 only
```

It needs two values, never printed and never committed:

- `ANTHROPIC_API_KEY` in `.dev.vars` (each run costs a little).
- `EVAL_ACCESS_TOKEN` in `.env.evals` (git-ignored by `.env.*`): an access token for an eval user on the deployed server.

Without either one it stops with a clear message and spends nothing.

### Getting the eval token with the MCP Inspector

1. Run `npx @modelcontextprotocol/inspector` and open the page it prints.
2. Transport **Streamable HTTP**, URL `https://learn-mcp-step-17.hafiznaveedchuhan.workers.dev/mcp`.
3. Open **Auth Settings** and choose **Quick OAuth Flow**. Sign in as the eval user (a member of a test company, not your own account) and approve.
4. Copy the access token the Inspector shows into `.env.evals` as `EVAL_ACCESS_TOKEN=...`. Don't paste it into a chat.

The token expires; get a new one the same way when the run says it is refused.

## The zero-cost route (what this fork does)

This fork has no Claude API credits, so the automated run has not been run. As the step's checklist and [The Quratulain Zero-Cost AI Workflow](../../docs/quratulain-zero-cost-ai-workflow.md) allow, a **complete manual pass** replaces it: all 30 prompts in claude.ai (or Claude Desktop) **and** in ChatGPT, with first-pass and final results in the two results files. `npm run evals` stays written and is ready for the day a key is added. The reason is recorded in `NOTES.md`.

## How to do the manual pass

1. Connect the deployed step 17 server in the client and sign in as a member of a seeded test company. Use a **new chat for each prompt**, so an earlier answer doesn't steer the next choice.
2. Paste the prompt exactly as written in the results file.
3. Fill in the row: the tool the model called, whether its arguments were right (the `expected_args` in `cases.json`), whether the expected widget appeared, and **Pass** or **Fail**. A tool in the case's `accept` list counts as a pass.
4. For a write prompt, the confirmation appearing is enough: decline it unless the case says otherwise.
5. After the first pass, look at every failure across both clients together: is it a description problem, two overlapping tools, or a client difference? Change descriptions (not the prompts), redeploy, and run the failed prompts again for the **Final** columns.
