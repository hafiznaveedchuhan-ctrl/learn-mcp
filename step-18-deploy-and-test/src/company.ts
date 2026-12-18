import { env } from "cloudflare:workers";
import { getAuth } from "./auth-instance";
import { requireIdentity, type CallContext, type Role } from "./identity";

/**
 * A company's people (step 07, Phase E, README prompt 5): which companies I am
 * in, inviting someone, removing someone. All of it is account data in D1
 * (Better Auth's tables), never business data in Neon.
 *
 * Every query is filtered by the company (ctx.orgId) or the user (ctx.userId)
 * from the VERIFIED context, never by tool input. The tools that call these
 * check the caller's admin role first (src/server.ts).
 *
 * Better Auth's organization endpoints expect a signed-in browser session, not
 * the connector's OAuth token, so:
 *   - invite_member writes the invitation through Better Auth's own database
 *     adapter, in exactly the shape its accept endpoint expects;
 *   - the invitee accepts on our /accept-invitation page, which calls Better
 *     Auth's endpoint with their session (it checks the email, the verified
 *     email, the expiry and single use);
 *   - remove_member is ONE atomic D1 statement, so the last-admin rule holds
 *     even when two admins remove each other at the same moment.
 */

/** Invitations last 48 hours, the same as Better Auth's own default. */
export const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;

/** At most this many companies are listed. */
export const MAX_COMPANIES = 50;

// ---------------------------------------------------------------------------
// list_my_companies
// ---------------------------------------------------------------------------

export interface MyCompany {
  name: string;
  role: Role;
  current: boolean;
}

/** The caller's own companies (by ctx.userId), with the one this token speaks for marked current. */
export async function myCompanies(ctx: CallContext): Promise<MyCompany[]> {
  const { userId, orgId } = requireIdentity(ctx);
  const { results } = await env.AUTH_DB
    .prepare(
      `SELECT o.id AS id, o.name AS name, m.role AS role
         FROM member m JOIN organization o ON o.id = m.organizationId
        WHERE m.userId = ?
        ORDER BY o.name
        LIMIT ?`,
    )
    .bind(userId, MAX_COMPANIES)
    .all<{ id: string; name: string; role: string }>();
  // Only names and roles go out: company ids are never shown to the model.
  return results.map((r) => ({ name: r.name, role: isAdminRole(r.role) ? "admin" : "member", current: r.id === orgId }));
}

/** The same rule as toRole() in src/tenant.ts: "admin" among Better Auth's comma-separated roles. */
function isAdminRole(stored: string): boolean {
  return stored.split(",").map((r) => r.trim()).includes("admin");
}

// ---------------------------------------------------------------------------
// invite_member
// ---------------------------------------------------------------------------

export class CompanyActionError extends Error {}

export interface Invitation {
  invitation_id: string;
  email: string;
  role: Role;
  expires_at: string;
  accept_url: string;
}

/** Better Auth's invitation row (migrations/0001), as its adapter reads and writes it. */
interface InvitationRow {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  inviterId: string;
}

export async function inviteMember(ctx: CallContext, rawEmail: string, role: Role): Promise<Invitation> {
  const { orgId, userId } = requireIdentity(ctx);
  // Better Auth compares the invitation's email with the session user's email,
  // and stores users' emails in lower case: store the invitation the same way.
  const email = rawEmail.trim().toLowerCase();

  const already = await env.AUTH_DB
    .prepare(
      `SELECT 1 AS found FROM member m JOIN user u ON u.id = m.userId
        WHERE m.organizationId = ? AND lower(u.email) = ?`,
    )
    .bind(orgId, email)
    .first<{ found: number }>();
  if (already) throw new CompanyActionError(`${email} is already a member of your company.`);

  const { adapter } = await getAuth(env).$context;
  const pending = await adapter.findMany<InvitationRow>({
    model: "invitation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  const now = Date.now();
  if (pending.some((inv) => new Date(inv.expiresAt).getTime() > now)) {
    throw new CompanyActionError(`${email} already has a pending invitation to your company. Share that link, or wait until it expires.`);
  }

  // The company is ctx.orgId and the inviter is ctx.userId: both from the
  // verified context. The adapter generates Better Auth's own opaque id.
  const created = await adapter.create<Omit<InvitationRow, "id">, InvitationRow>({
    model: "invitation",
    data: {
      organizationId: orgId,
      email,
      role,
      status: "pending",
      expiresAt: new Date(now + INVITATION_TTL_MS),
      createdAt: new Date(now),
      inviterId: userId,
    },
  });

  const acceptUrl = new URL("/accept-invitation", env.BETTER_AUTH_URL);
  acceptUrl.searchParams.set("id", created.id);
  return {
    invitation_id: created.id,
    email,
    role,
    expires_at: new Date(created.expiresAt).toISOString(),
    accept_url: acceptUrl.href,
  };
}

// ---------------------------------------------------------------------------
// remove_member
// ---------------------------------------------------------------------------

/** SQL for "this member row holds the admin role", the same rule as isAdminRole(). */
const IS_ADMIN = `(',' || replace(role, ' ', '') || ',') LIKE '%,admin,%'`;

export async function removeMember(ctx: CallContext, rawEmail: string): Promise<{ email: string; role: Role }> {
  const { orgId, userId } = requireIdentity(ctx);
  const email = rawEmail.trim().toLowerCase();

  const target = await env.AUTH_DB
    .prepare(
      `SELECT m.id AS id, m.userId AS userId, m.role AS role
         FROM member m JOIN user u ON u.id = m.userId
        WHERE m.organizationId = ? AND lower(u.email) = ?`,
    )
    .bind(orgId, email)
    .first<{ id: string; userId: string; role: string }>();
  // The same answer for "no such person" and "someone in another company", so nothing leaks.
  if (!target) throw new CompanyActionError(`${email} is not a member of your company.`);
  if (target.userId === userId) {
    throw new CompanyActionError("You can't remove yourself. Ask another admin of your company to do it.");
  }

  // ONE atomic statement: delete the row only if it is not an admin, or if
  // another admin remains. D1 runs statements one at a time, so two admins
  // removing each other at once can never leave the company with no admin.
  // In the same batch (one transaction), that email's pending invitations to
  // this company are cancelled, but only if the member row is really gone.
  const [deleted] = await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `DELETE FROM member
        WHERE id = ?1 AND organizationId = ?2
          AND (NOT ${IS_ADMIN}
               OR (SELECT count(*) FROM member WHERE organizationId = ?2 AND ${IS_ADMIN}) > 1)`,
    ).bind(target.id, orgId),
    env.AUTH_DB.prepare(
      `UPDATE invitation SET status = 'canceled'
        WHERE organizationId = ?1 AND lower(email) = ?2 AND status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM member WHERE id = ?3)`,
    ).bind(orgId, email, target.id),
  ]);

  if ((deleted?.meta.changes ?? 0) === 0) {
    // Only reachable in a race (another admin removed someone at the same
    // moment): removing them now would leave no admin, or they are already gone.
    throw new CompanyActionError(
      `${email} was not removed: the company must keep at least one admin, or they were removed at the same moment. Check with list_company_members.`,
    );
  }
  return { email, role: isAdminRole(target.role) ? "admin" : "member" };
}
