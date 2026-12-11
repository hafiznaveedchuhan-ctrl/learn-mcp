https://learn-mcp-step-04.hafiznaveedchuhan.workers.dev/mcp

Defence video: https://youtu.be/Hj2MtatabWk

# Step 04 notes: Auth (Better Auth + D1, companies and roles)

## 1. What I built

- The step 03 notes server, now behind sign-in. Five tools: `list_notes`, `get_note`, `create_note`, `delete_note`, and the admin-only `list_company_members` (read-only, with a title and an output schema). The `note://{id}` resource and the `summarize_notes` prompt are still there, also per user.
- **Better Auth 1.7.29 is the authorization server**, inside the same Worker (`src/auth.ts`):
  - `mcp()`: the OAuth 2.1 server and the protected-resource metadata for `/mcp`;
  - `cimd()`: Client ID Metadata Documents, with my own Workers fetcher `src/cimd-fetch.ts`;
  - `jwt()`: signing keys, so access tokens are signed JWTs;
  - `organization()`: companies (tenants), members and roles.
- **D1 database `learn-mcp-step-04-auth`** for auth data only. Two migrations:
  - `0001_better_auth.sql`: 15 tables, generated with `npx auth generate`;
  - `0002_rate_limit.sql`: the `rateLimit` table.
- **Its own KV namespace `learn-mcp-step-04-notes`** (binding `NOTES`), not step 03's.
- **Every note key is `org:<orgId>:user:<userId>:note:<id>`**, built in one helper, `ownerPrefix()` in `src/notes.ts`. No other file builds a KV key.
- **Sign-up creates a personal company** with the new user as its admin, so every user belongs to a tenant from the first sign-in.
- My choices:
  - **A1:** email and password sign-in.
  - **B1:** the company creator's role is `admin`, so the roles are just `member` and `admin`.
  - **C1:** CIMD preferred, DCR (Dynamic Client Registration) on only as a fallback.
  - **D1:** the company picker (`/select-company`) appears only for users with 2 or more companies.

## 2. How a call is authorized

1. A client calls `/mcp` with no token. It gets **401** and a `WWW-Authenticate` header whose `resource_metadata` points at `/.well-known/oauth-protected-resource/mcp`.
2. **Discovery.** The client reads the protected-resource metadata, then the authorization-server metadata at `/.well-known/oauth-authorization-server/api/auth`.
3. **Sign-in** on `/sign-in`. A user with 2 or more companies picks one on `/select-company`.
4. **Consent** on `/consent`. Consent is stored per company.
5. **Token.** The client exchanges the code, with its PKCE verifier, at `POST /api/auth/oauth2/token`. The access token:
   - is a signed JWT with header `typ: at+jwt`;
   - has `aud` containing exactly `<BETTER_AUTH_URL>/mcp`;
   - has issuer `<BETTER_AUTH_URL>/api/auth`;
   - carries `azp` and the `org_id` claim, which is the company chosen in step 3.
6. **`/mcp` checks the token on every request:**
   - signature, issuer, audience and expiry, plus that `azp` is present (`requireMcpAuth` from `@better-auth/mcp`);
   - then the header `typ` must be `at+jwt` (`src/index.ts`).

   A bad token gets 401.
7. **Role from D1, every request.**
   - The company comes only from the token's `org_id`. The server then reads the user's role from the D1 `member` table (`src/identity.ts`).
   - No `org_id`, or no member row, means **403**, and no MCP code or tool runs.
   - Tools read the caller only through `requireIdentity(ctx)`.

## 3. Client registration

- Both clients used **CIMD** (Client ID Metadata Documents). This is proven from the production `oauthClient` table, whose client IDs are:
  - ChatGPT: `https://chatgpt.com/oauth/client.json`
  - claude.ai: `https://claude.ai/oauth/mcp-oauth-client-metadata`
- DCR is on only as a fallback, because some MCP clients still need it. It is rate limited: 5 registrations per minute per IP. That limit is enforced once rate limiting is on; see section 7.

## 4. Tests

There are **57 tests, all passing**:
- `test/stateless.test.ts`: 21
- `test/auth.test.ts`: 8
- `test/tenancy.test.ts`: 14
- `test/security.test.ts`: 14

Every test that calls a tool on `/mcp` gets its token through the **real OAuth flow** (sign-up, register client, authorize with PKCE, consent, token endpoint), from `test/oauth.ts`. `signWithServerKeys` (a token signed with the server's keys, shaped like an access token) is used **only for negative tests**: wrong audience, no company, a company the user is not in, plus two control tokens that prove only one thing is wrong each time.

| # | Test | Proves |
|---|---|---|
| 1 | returns 401 with discovery info when there is no token | 401 + `resource_metadata` |
| 2 | serves protected-resource metadata for /mcp | resource = `/mcp`, auth server = `/api/auth` |
| 3 | serves authorization-server metadata that prefers CIMD and keeps DCR as a fallback | CIMD true, `none`, registration endpoint, S256 |
| 4 | returns 401 for a token signed with our keys but minted for another audience | audience check (with a control token that gets 200) |
| — | returns 403 and runs no tool when the token has no company | no `org_id` → 403, no KV write |
| 5 | user B cannot list, get, delete or read user A's note in the same company | per-user notes inside one company |
| 5b | Ben (Lahore Supplies) cannot list, get, delete or read Rosa's note (Karachi Traders) | cross-company isolation |
| 5c | returns 403 and runs no tool when the user is not a member of the token's company (in `test/auth.test.ts`) | a token for someone else's company is refused, no KV write |
| 6 | a member gets a 403-style error; an admin gets only their own company's people | admin-only tool, no other company's people |
| 7 | a user removed from the company gets 403 on the next /mcp call | removal works immediately |
| 7b | an admin demoted to member loses list_company_members on the SAME token | the role is read from D1, not the token |
| 8 | CIMD fetcher: refuses 301, 302, 303, 307 and 308 redirects; passes 304 Not Modified through; refuses an http: URL | the fetcher never follows redirects, and is https only (7 tests) |
| 9 | creates a personal company with the new user as admin | sign-up hook |
| — | no tool takes a company or user id as input | fails if any tool's input schema has `orgId`, `org_id`, `userId`, `user_id`, `organizationId` or `companyId` |

Security tests (`test/security.test.ts`):
- a JWT signed with our keys but without `typ: at+jwt` is refused with 401, even with the right audience;
- the real access token carries `typ: at+jwt`;
- an unregistered `redirect_uri` (another host, an extra path, an added query) never gets a code;
- a request without a PKCE `code_challenge` is refused, and the `plain` method is refused (S256 only);
- the 4th sign-in attempt from one IP within 10 seconds gets 429;
- CORS: the `/mcp` preflight allows any origin but never with credentials; `/.well-known/*` and `/api/auth/get-session` never allow a foreign origin with credentials; a sign-in POST from a foreign origin gets 403 (control: our own origin gets 401 for a wrong password);
- the session cookie is `__Secure-`, Secure, HttpOnly and SameSite=Lax on an https URL.

## 5. Manual tests

- **MCP Inspector, locally:**
  - A token minted for `127.0.0.1` was refused on `localhost`, an audience mismatch, as intended.
  - Rosa and Ben signed in, each in a separate company.
  - Ben called `get_note` with Rosa's real note id and got "No note with id".
  - Rosa still saw her note afterwards.
- **claude.ai and ChatGPT, on the deployed server:** both connected through the sign-in flow, both signed in as Rosa.

## 6. Security review (README prompt 8)

| # | Item | Status | Fix / evidence |
|---|---|---|---|
| 1 | Token validation | Fixed | Signature, issuer, exact `/mcp` audience, expiry and `azp` were already checked by `requireMcpAuth`. Added a check that the header `typ` is `at+jwt` (`src/index.ts`, `src/identity.ts`), after proving real tokens from Better Auth 1.7.29 carry it. `/token` is disabled and there is no `set-auth-jwt` header, so session JWTs are never handed out. |
| 2 | Redirect URIs + PKCE | OK | Exact match only, no wildcards; PKCE required for public clients, S256 only. Tests added. |
| 3 | DCR | OK, now rate limited | Kept on as a fallback. 5 registrations per minute per IP, now actually enforced. Recommendation: a Cloudflare WAF rate-limit rule on `/api/auth/oauth2/register`. |
| 4 | CORS | OK | `/mcp`: `*` without credentials (bearer tokens, not cookies). `/.well-known/*` and `/api/auth/*`: never a foreign origin with credentials. `trustedOrigins` is only our own URL. Tests added. |
| 5 | Cookies | OK | `__Secure-` prefix, Secure, HttpOnly, SameSite=Lax on the https URL. Test added. |
| 6 | Secrets | OK | `.dev.vars` is git-ignored; `vitest.config.ts` and `auth.cli.ts` use obvious dummy values only; a grep of the git-tracked files found no real secret. `BETTER_AUTH_SECRET` is a Wrangler secret. |
| 7 | Preview URLs | Fixed | `"workers_dev": true, "preview_urls": false` in `wrangler.jsonc`. A preview URL has a different host, so the token audience would not match, and it would be one more public copy of the server. |
| 8 | Error messages | OK | Another user's note and a missing note give the same "No note with id". A foreign company and a non-existent one give the same 403 message. |
| 9 | Sign-in rate limiting | Fixed | It was off in production (see section 7). Now on with D1 storage: sign-in and sign-up 3 per 10 s per IP. Test added. |

## 7. Problems found and fixed

- **A leftover `wrangler dev` started by Claude Code held port 8787**, so my own dev server could not start. I stopped the old process.
- **"ZodLazy is not a constructor"** at startup: some packages import `zod`, others `zod/v4`, and the bundle got two copies. I fixed it with `"alias": { "zod/v4": "zod" }` in `wrangler.jsonc`.
- **One-company users were sent to the company picker.** The session is created before the personal company exists. I fixed it: `postLogin` now reads the user's companies from the D1 `member` table, not the session.
- **Rate limiting was off in production.** Better Auth turns it on only when `NODE_ENV` is `production`, and Workers have no `NODE_ENV`. I enabled it explicitly with `storage: "database"` (D1, shared by every copy of the Worker), plus migration `0002_rate_limit.sql`. That migration must be applied with `--remote` before deploying.
- **The `typ: at+jwt` check was added only after proving real tokens carry it.** I got a token from the real token endpoint, with no custom signer, and its header was `{"typ":"at+jwt","alg":"EdDSA",...}`. The auth plan's risk note was that Better Auth 1.7 does not *check* `typ` when it verifies a token; it does *set* it on access tokens.
- **`"preview_urls": false`**, for the reason in item 7 above.
- **Test timeout raised to 30 s.** Better Auth's cold start made the first tests time out at Vitest's 5 s default.
- **Chrome showed `ERR_QUIC_PROTOCOL_ERROR` on the authorize step.** This was a problem on the client network: the server had returned a correct 302 redirect.

## 8. Known gaps

- **No DNS pinning in the Workers CIMD fetcher.** It refuses redirects and anything that is not https, but it cannot pin the resolved IP address the way a Node fetcher can.
- **The 401 and 403 responses on `/mcp` have no CORS header.** Claude and ChatGPT call from their servers, so this does not matter for them, but a browser-based client could not read the 401.
- **The older tools still use bare `inputSchema` shapes.** AGENTS.md prefers `z.object(...)`. `list_company_members` already uses `z.object`.
- **ChatGPT and claude.ai were tested as the same user (Rosa).** Cross-company isolation is proven by test 5b and by hand in the MCP Inspector.
- **Single sign-on (SSO, prompt 9, optional) was skipped.**

## 9. Four questions

1. Step 04 puts a proper guard at the door: Better Auth signs people in from Claude or ChatGPT and gives them a token, and /mcp checks that token on every call before it opens the cupboard. Every user belongs to a company with a role (member or admin), and Rosa and Ben each see only their own box of notes; only an admin can list the company's members.
2. Design decision: the token says which company the user chose, but I do NOT trust the token for the role. On every request the server reads the user's role from the member table in D1, so removing or demoting someone takes effect on the very next call, not when the token expires. Tests 7 (removal) and 7b (demotion on the same token) prove it.
3. Change I made: Claude Code's auth plan only tested two users in the SAME company. Our real case is two DIFFERENT companies (Rosa at Karachi Traders, Ben at Lahore Supplies), so before approving I had it add test 5b (cross-company) and 5c (a token whose org_id is a company the user does not belong to gets 403). Later I also added 7b (demotion on the same token).
4. The company comes ONLY from the verified sign-in token (the org_id claim, chosen when the user connected). No tool takes a company or user ID as input, and a test fails if any tool schema has one. The role is read from D1 on every call. Every KV key starts with org:<orgId>:user:<userId>:, built in one helper, so Ben's lookups only ever search inside his own prefix. Test 5b proves it: Rosa creates a note, and Ben cannot list, get, delete or read it, even with its real id. I also checked this by hand in the MCP Inspector.

## 10. Reflection

(three lines in my own words)
- What I learned: how a remote MCP server becomes an OAuth-protected resource: a 401 with resource_metadata leads the client to discovery, Better Auth signs the user in and issues a token with org_id and our /mcp audience, and every request re-checks the role in D1.
- What was hard and how I got past it: a leftover wrangler dev from Claude Code held port 8787, and 127.0.0.1 vs localhost broke the audience match; I traced the process with PowerShell, stopped only that one, and used the exact URL the server names itself with. I also made Claude Code prove real tokens carry typ at+jwt before I redeployed.
- What I will learn next on my own: how JWT signing and JWKS work (kid, EdDSA) and how Enterprise-Managed Authorization (ID-JAG) differs from SSO, from the MCP authorization spec and the Better Auth docs.