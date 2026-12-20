# Operations

## Investigating a connected host that cannot call a tool

Record the host, account alias, exact prompt, local time and timezone. In Cloudflare Workers telemetry select only learn-mcp-step-21-staging and the attempt window. Filter /mcp by method, protocol version and host user agent. Keep only timestamp, method, response status, Worker version, request ID and sanitized outcome. Exclude Node probes when scoring host calls.

1. Check server/discover and tools/list separately. HTTP 200 cannot prove that the host accepted the catalog. Inspect its visible tool list. If absent, preserve the failure before refreshing metadata.
2. Look for tools/call. For 401 inspect the challenge and reauthorize. For 403 verify the current membership and grant. Never retrieve a stored token. For 200 examine JSON-RPC errors and isError separately.
3. Join Worker invocation and application logs on Cloudflare metadata request ID. The application's requestId is a separate value. Check tool, outcome and elapsed time. A missing tool log can also indicate a failure before the handler.
4. When data succeeds but the widget is absent, check resources/read and compare text with structured rows. A cached resource may need no new fetch. Preserve a sanitized screenshot and record the host version.

For example, the automated stock read on December 20 had Cloudflare request ID 3a98108e5e5cfa931380544aa2cc4431 and application requestId b0a97832-52f6-4244-aaf9-ea8333a98104 with outcome success. This was a synthetic probe.

Cloudflare Workers logging and tracing are enabled in the typed configuration. Inspect the correct environment and Worker version. Correlate requestId on tool logs, inventory.* spans and inventory.audit_log request_id for committed writes. Outcomes are success, refused or error. Confirmation previews count as refusals until a subsequent confirmed call. Scope failures are logged separately. Never export raw tokens, business notes or connection details.

Before release, trace a test issue and receipt in staging. Verify the row, response and widget agree. Check worker error rate, latency, denied calls, connection interruptions, D1 failures, Durable Object limits and billing usage. Investigate any isolation failure immediately. Compare repeated delivery references against the ledger before retrying. Alerts, retention settings and live trace evidence remain unverified.

If error rates rise after deployment, follow RELEASE.md. Keep only sanitized timestamps, request IDs, affected version and the mitigation in incident notes.
