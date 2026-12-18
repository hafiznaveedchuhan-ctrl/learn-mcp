/**
 * Step 17: the automated eval run (npm run evals), in two parts.
 *
 *   npm run evals                     both parts
 *   npm run evals -- --choice-only    part 1 only
 *   npm run evals -- --connector      part 2 only
 *
 * Step 18 used this as the release gate on staging. Step 19 has one Worker:
 *   npm run evals -- --target production --min-pass 0.9
 *   --target production  the server to test (src/environments.ts); the default
 *   --min-pass <0..1>            exit 1 ("release blocked") if the share of cases with the
 *                                right tool AND arguments, over every part run, is lower
 *
 * Part 1, choice-only: reads the tool definitions from the deployed server's
 * tools/list, sends each prompt in evals/cases.json to the Claude API with
 * those definitions, and reads the tool_use blocks Claude returns (tool name
 * and input). Nothing runs: we only score which tool and arguments it chose.
 *
 * Part 2, MCP connector: the read-only cases only, with the deployed server
 * attached through the Claude API's MCP connector (beta header
 * mcp-client-2025-11-20). The API really calls the tools; write tools are
 * switched off in the toolset, so nothing can change. The API returns no
 * widgets, so widgets are checked in the manual pass (evals/results-*.md).
 *
 * Secrets, read from the environment and never printed:
 *   ANTHROPIC_API_KEY    from .dev.vars locally, or the CI secret of the same name
 *                        (it costs a little per run)
 *   EVAL_ACCESS_TOKEN    from .env.evals: an access token for an eval user on
 *                        the deployed server (get it with the MCP Inspector's
 *                        Quick OAuth Flow, see evals/README.md)
 *   EVAL_SERVER_URL      optional; overrides --target
 * Without the key or the token it stops with a clear message and spends nothing.
 *
 * Writes evals/results-api.md (a table per part) and prints only the score.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ORIGINS, type DeployEnv } from "../src/environments.ts";

const stepDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
const targetArg = flag("--target") ?? "production";
if (targetArg !== "production") {
  console.error(`--target must be production (step 19 has one Worker), not "${targetArg}".`);
  process.exit(1);
}
const TARGET: DeployEnv = targetArg;
const minPassArg = flag("--min-pass");
const MIN_PASS = minPassArg === undefined ? undefined : Number(minPassArg);
if (MIN_PASS !== undefined && !(MIN_PASS >= 0 && MIN_PASS <= 1)) {
  console.error(`--min-pass must be a number from 0 to 1, not "${minPassArg}".`);
  process.exit(1);
}
const SERVER_URL = process.env.EVAL_SERVER_URL ?? `${ORIGINS[TARGET]}/mcp`;
const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-5";
const API = "https://api.anthropic.com/v1/messages";
const MCP_BETA = "mcp-client-2025-11-20";
const PROTOCOL = "2026-07-28";

interface EvalCase {
  id: number;
  persona: string;
  prompt: string;
  expected_tool: string;
  expected_args: Record<string, unknown>;
  expected_widget: string | null;
  read_only: boolean;
  accept: string[];
  note: string;
}
interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}
interface Choice {
  tool: string | null;
  input: Record<string, unknown>;
}
interface Row {
  c: EvalCase;
  choice: Choice;
  toolOk: boolean;
  argsOk: boolean;
  error?: string;
}

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const apiKey = process.env.ANTHROPIC_API_KEY;
const token = process.env.EVAL_ACCESS_TOKEN;
if (!apiKey) {
  stop(
    `No ANTHROPIC_API_KEY (.dev.vars locally, a secret in CI), so the automated eval against ${TARGET} did not run and spent nothing.` +
      (MIN_PASS !== undefined ? " RELEASE BLOCKED: the gate can't pass without a run. Use the manual pass (evals/results-*.md) and record it." : " Use the manual pass (evals/README.md)."),
  );
}
if (!token) stop("No EVAL_ACCESS_TOKEN in .env.evals. Get one with the MCP Inspector (evals/README.md), then run again.");

const runChoice = !argv.includes("--connector");
const runConnector = !argv.includes("--choice-only");

const cases = (JSON.parse(await readFile(join(stepDir, "evals", "cases.json"), "utf8")) as { cases: EvalCase[] }).cases;

/** tools/list from the deployed server, as an MCP client sends it (JSON or one SSE event back). */
async function listTools(): Promise<McpTool[]> {
  const res = await fetch(SERVER_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": PROTOCOL,
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const text = await res.text();
  if (!res.ok) stop(`tools/list on the deployed server answered HTTP ${res.status}. Is the token still valid?`);
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
  const msg = JSON.parse(json) as { result?: { tools?: McpTool[] } };
  const tools = msg.result?.tools;
  if (!tools?.length) stop("tools/list returned no tools.");
  return tools;
}

async function claude(body: Record<string, unknown>, beta?: string): Promise<{ content: Array<Record<string, unknown>> }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-api-key": apiKey!,
    "anthropic-version": "2023-06-01",
  };
  if (beta) headers["anthropic-beta"] = beta;
  const res = await fetch(API, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) {
    // The error body names the problem (credits, model, beta); it never holds our key.
    throw new Error(`Claude API HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return (await res.json()) as { content: Array<Record<string, unknown>> };
}

const SYSTEM =
  "You are Stockroom's sales assistant for a small distributor. Use the connected Stockroom tools to answer. " +
  "If a tool needs something the user has not given (an id, an email), ask instead of guessing.";

/** The first tool call in a response (tool_use for part 1, mcp_tool_use for part 2). */
function firstCall(content: Array<Record<string, unknown>>, type: string): Choice {
  const block = content.find((b) => b.type === type);
  return block ? { tool: String(block.name), input: (block.input as Record<string, unknown>) ?? {} } : { tool: null, input: {} };
}

/** Every expected argument must match (strings compared without case or extra spaces). */
function argsMatch(expected: Record<string, unknown>, got: Record<string, unknown>): boolean {
  const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : JSON.stringify(v));
  return Object.entries(expected).every(([k, v]) => norm(got[k]) === norm(v));
}

function score(c: EvalCase, choice: Choice): Row {
  const toolOk = choice.tool === c.expected_tool || (choice.tool !== null && c.accept.includes(choice.tool));
  const argsOk = choice.tool === c.expected_tool ? argsMatch(c.expected_args, choice.input) : toolOk;
  return { c, choice, toolOk, argsOk };
}

async function partChoice(tools: McpTool[]): Promise<Row[]> {
  const defs = tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema }));
  const rows: Row[] = [];
  for (const c of cases) {
    try {
      const res = await claude({ model: MODEL, max_tokens: 1024, system: SYSTEM, tools: defs, messages: [{ role: "user", content: c.prompt }] });
      rows.push(score(c, firstCall(res.content, "tool_use")));
    } catch (error) {
      rows.push({ c, choice: { tool: null, input: {} }, toolOk: false, argsOk: false, error: String(error) });
    }
  }
  return rows;
}

async function partConnector(tools: McpTool[]): Promise<Row[]> {
  // Allowlist: only the tools that no read-only case's tool list leaves out, so no write can run.
  const readOnly = new Set(cases.filter((c) => c.read_only).flatMap((c) => [c.expected_tool, ...c.accept]));
  readOnly.delete("open_order_form"); // shows a form only; nothing to check without a client
  const configs = Object.fromEntries(tools.filter((t) => readOnly.has(t.name)).map((t) => [t.name, { enabled: true }]));
  const rows: Row[] = [];
  for (const c of cases.filter((x) => x.read_only && readOnly.has(x.expected_tool))) {
    try {
      const res = await claude(
        {
          model: MODEL,
          max_tokens: 1024,
          system: SYSTEM,
          messages: [{ role: "user", content: c.prompt }],
          mcp_servers: [{ type: "url", url: SERVER_URL, name: "stockroom", authorization_token: token }],
          tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs }],
        },
        MCP_BETA,
      );
      rows.push(score(c, firstCall(res.content, "mcp_tool_use")));
    } catch (error) {
      rows.push({ c, choice: { tool: null, input: {} }, toolOk: false, argsOk: false, error: String(error) });
    }
  }
  return rows;
}

const allRows: Row[] = [];
function table(title: string, rows: Row[]): string {
  allRows.push(...rows);
  const pass = rows.filter((r) => r.toolOk && r.argsOk).length;
  const lines = [
    `## ${title}: ${pass}/${rows.length} pass`,
    "",
    "| # | Prompt | Expected | Chosen | Arguments sent | Tool | Args |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${r.c.id} | ${r.c.prompt.replace(/\|/g, "/")} | ${r.c.expected_tool} | ${r.choice.tool ?? (r.error ? "error" : "none (answered or asked)")} | ` +
        `\`${JSON.stringify(r.choice.input).replace(/\|/g, "/").slice(0, 120)}\` | ${r.toolOk ? "pass" : "FAIL"} | ${r.argsOk ? "pass" : "FAIL"} |`,
    ),
  ];
  return lines.join("\n");
}

const tools = await listTools();
const parts: string[] = [
  "# Automated eval results (Claude API)",
  "",
  `Model \`${MODEL}\`, server \`${SERVER_URL}\`, ${tools.length} tools, run ${new Date().toISOString()}.`,
  "Widgets are not checked here: the API returns none. See results-claude.md and results-chatgpt.md.",
  "",
];
if (runChoice) parts.push(table("Part 1, choice-only (all 30 prompts, nothing runs)", await partChoice(tools)), "");
if (runConnector) parts.push(table("Part 2, MCP connector (read-only prompts, tools really run)", await partConnector(tools)), "");
await writeFile(join(stepDir, "evals", "results-api.md"), parts.join("\n"));
console.log(parts.filter((p) => p.startsWith("## ")).join("\n"));
console.log("Wrote evals/results-api.md");

// Step 18: the release gate.
if (MIN_PASS !== undefined) {
  const passed = allRows.filter((r) => r.toolOk && r.argsOk).length;
  const rate = allRows.length === 0 ? 0 : passed / allRows.length;
  const line = `Eval gate on ${TARGET}: ${passed}/${allRows.length} = ${(rate * 100).toFixed(1)}% (minimum ${(MIN_PASS * 100).toFixed(1)}%)`;
  if (rate < MIN_PASS) {
    console.error(`${line}. RELEASE BLOCKED.`);
    process.exitCode = 1;
  } else {
    console.log(`${line}. Gate passed.`);
  }
}
