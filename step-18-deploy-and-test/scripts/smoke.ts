/**
 * Step 18: a smoke test of a DEPLOYED environment, from outside, with no
 * secret and no account: it checks what every MCP client sees before it signs
 * in. CI runs it on staging after each staging deploy (the staging-gate job)
 * and on production after each production deploy; you can run it any time:
 *
 *   node scripts/smoke.ts --target staging
 *   node scripts/smoke.ts --target production
 *
 * Checks (each prints ok or FAIL; any FAIL exits 1):
 *   SM-1 POST /mcp without a token answers 401 (not 403, not 5xx)
 *   SM-2 its WWW-Authenticate names resource_metadata on the SAME origin
 *   SM-3 that metadata names <origin>/mcp as the resource, and exactly the
 *        scopes stockroom:read, stockroom:write and stockroom:admin
 *   SM-4 the authorization server it names is this origin (no other issuer)
 *   SM-5 a made-up bearer token is refused with 401
 *   SM-6 an unknown path answers 404, and nothing answers with a stack trace
 *   SM-7 every response names the live release in its stockroom-version header
 *        (printed, so RELEASE.md's deploy and rollback checks read it from here)
 *
 * It never signs in and never calls a tool, so it can't touch tenant data.
 */
import { ORIGINS, type DeployEnv } from "../src/environments.ts";

const i = process.argv.indexOf("--target");
const target = i >= 0 ? process.argv[i + 1] : undefined;
if (target !== "staging" && target !== "production") {
  console.error("Usage: node scripts/smoke.ts --target staging|production");
  process.exit(1);
}
const origin = ORIGINS[target as DeployEnv];
const mcpUrl = `${origin}/mcp`;
// The checker's own name, so Cloudflare's bot protection treats it like any MCP client.
const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "stockroom-smoke/1.0" };
const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

let failed = 0;
function check(id: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${id} ${detail}`);
  if (!ok) failed++;
}
function noStack(body: string): boolean {
  return !/\bat [\w.<>]+ \(|node_modules|\.ts:\d+:\d+/.test(body);
}

console.log(`Smoke test of ${target}: ${mcpUrl}`);

// SM-1, SM-2
const anon = await fetch(mcpUrl, { method: "POST", headers, body: ping });
const anonBody = await anon.text();
check("SM-1", anon.status === 401, `no token -> ${anon.status}`);
const challenge = anon.headers.get("www-authenticate") ?? "";
const metaUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
check("SM-2", !!metaUrl && new URL(metaUrl).origin === origin, `resource_metadata -> ${metaUrl ?? "missing"}`);

// SM-3, SM-4
if (metaUrl) {
  const metaRes = await fetch(metaUrl, { headers: { accept: "application/json", "user-agent": headers["user-agent"] } });
  const meta = (await metaRes.json().catch(() => ({}))) as { resource?: string; scopes_supported?: string[]; authorization_servers?: string[] };
  const scopes = [...(meta.scopes_supported ?? [])].sort().join(" ");
  check("SM-3", meta.resource === mcpUrl && scopes === "stockroom:admin stockroom:read stockroom:write", `resource ${meta.resource ?? "?"}, scopes [${scopes}]`);
  const servers = meta.authorization_servers ?? [];
  check("SM-4", servers.length > 0 && servers.every((s) => new URL(s).origin === origin), `authorization_servers [${servers.join(", ")}]`);
} else {
  check("SM-3", false, "no metadata URL to read");
  check("SM-4", false, "no metadata URL to read");
}

// SM-5
const fake = await fetch(mcpUrl, { method: "POST", headers: { ...headers, authorization: "Bearer not-a-real-token-0000" }, body: ping });
const fakeBody = await fake.text();
check("SM-5", fake.status === 401, `made-up token -> ${fake.status}`);

// SM-6
const missing = await fetch(`${origin}/this-path-does-not-exist`, { headers: { "user-agent": headers["user-agent"] } });
const missingBody = await missing.text();
check("SM-6", missing.status === 404 && [anonBody, fakeBody, missingBody].every(noStack), `unknown path -> ${missing.status}, no stack traces`);

// SM-7
const versions = new Set([anon, fake, missing].map((r) => r.headers.get("stockroom-version") ?? "missing"));
const live = [...versions][0] ?? "missing";
check("SM-7", versions.size === 1 && /^\d+\.\d+\.\d+$/.test(live), `stockroom-version -> ${[...versions].join(", ")}`);

console.log(failed === 0 ? `Smoke test of ${target} passed.` : `Smoke test of ${target}: ${failed} check(s) failed.`);
if (failed > 0) process.exitCode = 1;
