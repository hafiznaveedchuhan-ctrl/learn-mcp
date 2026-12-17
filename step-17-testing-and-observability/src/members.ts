import { env } from "cloudflare:workers";

/**
 * Company members, read from Better Auth's tables in D1.
 *
 * Always filtered by the company of the CURRENT request (the verified org_id),
 * which the caller passes in from requireIdentity(); never from tool input.
 */

export interface CompanyMember {
  name: string;
  email: string;
  role: string;
}

/** The most members one call returns: enough for small companies, and keeps the result small. */
export const MAX_MEMBERS = 100;

export async function listCompanyMembers(orgId: string): Promise<CompanyMember[]> {
  const { results } = await env.AUTH_DB
    .prepare(
      `SELECT u.name AS name, u.email AS email, m.role AS role
         FROM member m JOIN user u ON u.id = m.userId
        WHERE m.organizationId = ?
        ORDER BY u.name
        LIMIT ?`,
    )
    .bind(orgId, MAX_MEMBERS)
    .all<CompanyMember>();
  return results;
}
