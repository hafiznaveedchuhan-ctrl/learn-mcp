# Observability: where to look when something breaks

Worker: `learn-mcp-step-19`. Logs and traces are switched on in `cloudflare.config.ts` (`observability.logs` with invocation logs, `observability.traces` at sampling rate 1). Traces are kept for 7 days.

## What the server records

| Signal | Where it comes from | What it holds |
| --- | --- | --- |
| **Tool-call log line** | `src/audit.ts`, one per tool call | `{"audit":"tool_call","org","user","tool","outcome","request_id","ms","era","error_type","trace_id"}` |
| **Tenant log lines** | `tenantLog()` in `src/tenant.ts` | `org:<orgId> <fixed text>`: what went wrong, never row values or error messages |
| **Audit rows** | `public.audit_log` in Neon (write and admin tools only) | the same ids and outcome, append-only |
| **Automatic spans** | Workers traces | every fetch, D1 query, KV read, Durable Object call, queue send and Workflow call |
| **Custom spans** | `src/tracing.ts` | `db.transaction` (one tenant transaction: connect, BEGIN, `set_config`, the queries, COMMIT), `queue.send`, `queue.consume`, `workflow.create` |
| **Metrics** | Workers dashboard, **Metrics** tab | requests, errors, CPU and wall time, per Worker; queue backlog and Workflow runs on their own pages |

Nothing secret or personal is ever recorded: no argument, email, name, token, connection string or row value, in logs or span attributes. `test/logging.test.ts` and `test/audit.test.ts` (AU-4) check the log line; `test/secrets.test.ts` checks answers and logs.

### `outcome` and `error_type`

| `outcome` | `error_type` | Meaning |
| --- | --- | --- |
| `ok` | `null` | The tool did its job |
| `confirmation_requested` | `null` | A destructive tool asked the user to confirm (nothing written yet) |
| `refused` | `tool_error` | The tool returned a clear, recoverable error (bad input, no right, a limit) |
| `error` | `pg_<SQLSTATE>` | A database error, for example `pg_40001` (serialization), `pg_42501` (permission denied: a row-level security or grant problem), `pg_57P01` (connection dropped) |
| `error` | a class name | Any other thrown error, for example `TypeError` (a bug) or `unknown` |

### Following work into the background

A queue consumer or a Workflow run is a new invocation, so it gets a new trace. The request's trace id travels with the work as `traceId` (next to the tenant envelope, never inside it), and the consumer's `queue.consume` span or the Workflow run carries it as the attribute **`stockroom.parent_trace_id`**. Search for that attribute with the request's `trace_id` to find the background work it started.

## Where to look

1. **Live, while reproducing:** ask Claude to run `npx cf observability tail --worker learn-mcp-step-19` and repeat the failing prompt. Each line is JSON; look for the `tool_call` line of your tool.
2. **After the fact:** Cloudflare dashboard → **Workers & Pages** → `learn-mcp-step-19` → **Observability**. Filter the logs by `tool`, `org`, `outcome = error` or `request_id`, then open the trace with the line's `trace_id`.
3. **In the trace:** look at which span took the time or failed.
   - Most time before the first query inside `db.transaction`: waiting for a connection (Hyperdrive or Neon waking up), not a slow query.
   - A failed `queue.send` or `workflow.create`: the tool already told the user to try again, and the import or report row was ended as refused.
   - A D1 span at the start of every call: the per-request membership and role check (expected).
4. **Background work:** the queue's page shows the backlog and the dead-letter queue (`-order-imports-dlq`, `-events-dlq`); `get_import_status` and `get_report_status` show what the user sees. Then find the consumer's trace by `stockroom.parent_trace_id`.
5. **Who did what:** query `public.audit_log` for the company (as the owner, read-only), by `request_id`.

## Common problems

| Symptom | First place to look |
| --- | --- |
| A user says a tool "doesn't work" | The `tool_call` line for that user and tool: `outcome` and `error_type` |
| Many `pg_42501` errors | A migration or grant change; `db.transaction` spans failing for one company point to row-level security |
| Slow answers | Trace waterfall: connection wait in `db.transaction`, or a slow D1 membership check |
| An import stuck at "running" | Queue backlog and the DLQ, then `queue.consume` spans with the import's parent trace |
| A report never finishes | Workflow run page (its steps and retries), then the run's trace |
| The model picks the wrong tool | Not a log problem: run the evals (`evals/README.md`) |

## Cost

Sampling is 1 (every request) because the server is small. Stored logs and traces count toward Cloudflare Observability usage, so lower `headSamplingRate` in `cloudflare.config.ts` when traffic grows.
