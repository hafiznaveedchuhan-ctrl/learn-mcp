# Stockroom Inventory security review

**Scope.** Protect inventory balances, prices, tenant boundaries, purchase authority, private drafts, credentials and logs. An AI client, browser iframe, supplier note, user-entered order note or foreign identifier may supply unreliable instructions. Treat inputs as data. Never authorize a change from an annotation, client-side button, claimed role or note.

## Trust boundaries and evidence

| Threat | Server control | Check or remaining exercise |
|---|---|---|
| Missing or wrong token | Better Auth verifies issuer, signature, expiry and resource. Require access-token type and scopes. | Workers anonymous and wrong-audience tests. Recheck remote discovery and expiry on staging. |
| Stale authority | Re-read D1 member and shared tenant per request. Map member to staff and admin/owner to manager. | Workers demotion and deletion test. |
| Tenant escape | One transaction sets local tenant and actor, forced RLS, invoker views and composite foreign keys. Foreign orders appear missing. | PostgreSQL cross-org insert/read/approval tests and OAuth catalog isolation. Repeat against the real restricted Neon role. |
| Injection | Parameterized SQL, bounded Zod inputs, React escaping and plain data notes. No user SQL or dynamic code. | Tests use hostile supplier and order text and verify pending state. Chrome fixture displays inert markup. E25 live model behavior pending. |
| Approval spoofing | Manager guard plus SDK-verified, five-minute sealed request state bound to caller, method, arguments and tool. Typed second-call fallback. | Workers test rejects foreign, stale, replayed draft confirmation. Recheck modern form, cancellation and expiry in clients. |
| Lost or duplicated stock | Transaction advisory lock per organization, immutable movement history, stable operation keys, delivery uniqueness and original order references. | PostgreSQL retry, over-receipt rollback, stale duplicate approval and negative balance checks. Real concurrent connection load test pending. |
| Draft leaks and overwrites | Server-derived object name, version checks, limit of 25 lines and 30 write attempts per minute. Expiration checked on next access after seven inactive days. | Workers isolation, version and rate tests. Recheck elapsed-time expiry in staging. |
| Credential leakage | Worker secrets, isolated environments, ignored local variables, credential-pattern scan and no raw arguments in tool logs. | Run check:security and review Git diff and evidence manually. Pattern matching cannot guarantee absence of secrets. |

## Operational constraints

The staging diagnostic uses a native public OAuth client, a random loopback port, state validation, PKCE S256 and stockroom:read. Credentials stay in the sign-in page. The script holds the access token in memory and refuses unexpected organizations, scopes, audiences, redirects and MCP methods. Its local claim checks prevent selecting the wrong fixture. The Worker remains responsible for validating the token and resolving membership. No existing host credentials are exported. Local tests cover missing read scope and SDK discovery with read scope alone.

Use an isolated non-owner Neon login with only inventory_runtime membership, no superuser, database creation or BYPASSRLS. No owner credentials in Workers. Never share keys in chat. Verify D1 identities out of band before linking users. The inherited sign-in creates a personal organization. Do not join users by matching a typed email. Invitation acceptance requires a verified address and email delivery is not configured. Pilot onboarding requires operator-managed membership.

Keep synthetic records in staging. Never connect real customers before authentication, tenant isolation, pricing visibility, logs, restore procedures and the business oracle have been reviewed. The typed fallback depends on the host obtaining real user input. It cannot independently prove a human typed the answer. No automated supplier dispatch or payments are implemented.

For suspected leakage, pause deployment and affected writes, revoke credentials and sessions, rotate impacted keys through secure prompts, preserve sanitized request IDs, identify affected records and rerun negative tests before reopening. Never delete stock history to conceal an error.
