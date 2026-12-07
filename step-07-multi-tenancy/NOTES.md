https://learn-mcp-step-07.hafiznaveedchuhan.workers.dev/mcp

# Step 07 notes: multi-tenancy

## Four questions

1. **What does this step do?**
   It turns the step 6 sales server into one deployment that serves many companies safely. Most companies share tables with row-level security; an enterprise company (Lahore Supplies) gets its own database behind a tenant router, and the tools never know which tier they are on.

2. **One design decision and why.**
   I kept each company's tier in a D1 `tenant` table, not in Neon. The router must know the tier before it can choose a database, so storing it in Neon would need an extra round trip to the shared database first. The tier is read in the same D1 query that re-checks membership and role, so it costs nothing extra. A company with no tenant row is refused (403), never treated as shared, so the router fails closed.
   I also made the enterprise database a second database on the same Neon branch, because my free plan was at 10/10 branches. TENANCY.md says honestly that this is not a true silo: it shares compute, restore point and the connector role. A real enterprise customer would get its own Neon project, and the router code would not change.

3. **One thing Claude proposed that I changed.**
   Claude's plan had me set the connector role's password by typing it into the Neon SQL Editor, and then into a PowerShell variable. PowerShell saves typed commands in its history file, so the password would sit on disk. I changed it so `scripts/set-connector-password.ts` generates the password itself, sets it, and writes the connector connection strings straight into git-ignored files. I never see or type it, and at deploy time Hyperdrive reads the string from that file into a variable.

4. **Where the company comes from, and which test proves isolation.**
   The company comes only from the verified token that the user chooses when they connect. No tool takes an org or user id, and there is no switch-company tool. On every request, `resolveTenant` re-checks membership, role and tier in D1, so a removed member gets 403 on their very next call. Every business query runs inside `forTenant`, which sets the company for one transaction, with RLS forced in both databases.
   The proof is the cross-tenant suite in `test/tenancy/` (192/192 on 2026-12-06):
   - Karachi Traders (shared) and Lahore Supplies (enterprise) attack each other through every tool, guessed cursors, URIs and KV keys.
   - A query with no WHERE clause, run as the connector, returns no rows from the other company in either database.
   - A token for a company the user doesn't belong to gets 403, and so does a removed member's next call.
   - A planted router that ignores the tier is caught by the same detector (`test/tenancy/planted-router.test.ts`).

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _

## Reflection

- **Learned:** Multi-tenancy is a design for the whole server, not just one SQL filter. The company comes from the token, the router picks the right database, the KV keys start with `org:<id>`, and a test suite that tries to cross the line proves it holds.
- **Hard:** Keeping secrets safe on Windows with npm 12, which prints commands, and with Neon at its branch limit. I got past it by having the scripts generate and store passwords, by writing the owner strings through a masked prompt, and by using a second database instead of a new branch.
- **Next on my own:** I'll learn Steps 0–10 again from zero after Step 10. For this step, the focus is the three isolation models (pool, bridge, silo) and how per-company single sign-on (prompt 6, skipped here) would work.