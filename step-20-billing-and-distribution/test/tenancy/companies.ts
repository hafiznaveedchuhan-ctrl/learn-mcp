/**
 * Step 07, Phase F (README prompt 7): the two companies every cross-tenant test
 * attacks from, built FRESH per test file (files run in parallel), through the
 * real sign-up, company and OAuth flows (../oauth.ts).
 *
 *   Karachi Traders  shared tier      HYPERDRIVE             -> stockroom_test
 *                    Rosa (admin), Sam (member)
 *   Lahore Supplies  enterprise tier  HYPERDRIVE_ENTERPRISE  -> stockroom_test_enterprise
 *                    Ben (admin), Lee (member)
 *
 * Fictional data only (../sales-fixtures.ts). Each company's names start with
 * its own marker, so a test can tell whose row came back.
 */
import { env } from "cloudflare:workers";
import type { Tier } from "../../src/tenant";
import type { TenantBinding } from "../../src/tenant-databases";
import { addMember, connect, createCompany, signUpUser, type Connection, type SignedUpUser } from "../oauth";
import { withOwnerDb, withOwnerTenant } from "../owner-db";
import { insertKnownCompany } from "../sales-fixtures";

export interface Person {
  user: SignedUpUser;
  conn: Connection;
}

export interface Company {
  key: "karachi" | "lahore";
  name: string;
  orgId: string;
  tier: Tier;
  binding: TenantBinding;
  /** Every customer and product name of this company starts with it. */
  marker: string;
  /** The fixture's quantity scale: totals differ between the two companies. */
  scale: number;
  admin: Person;
  member: Person;
  customerEmail: string;
  customerName: string;
  productName: string;
}

export interface TwoCompanies {
  karachi: Company;
  lahore: Company;
}

/** Moves a company to another tier in the test D1 (what scripts/set-tier.ts prints for an operator). */
export async function setTier(orgId: string, tier: Tier, binding: TenantBinding): Promise<void> {
  await env.AUTH_DB.prepare("UPDATE tenant SET tier = ?, databaseBinding = ? WHERE organizationId = ?").bind(tier, binding, orgId).run();
}

async function person(name: string, orgId: string, role: "admin" | "member", user?: SignedUpUser): Promise<Person> {
  const u = user ?? (await signUpUser(name));
  if (role === "member") await addMember(orgId, u.userId, "member");
  // The user has 2 companies (their personal one + this one), so this goes through the real picker.
  return { user: u, conn: await connect(u.cookie, orgId) };
}

async function company(
  key: Company["key"],
  label: string,
  names: { company: string; admin: string; member: string },
  tier: Tier,
  binding: TenantBinding,
  scale: number,
): Promise<Company> {
  const adminUser = await signUpUser(`${names.admin} ${label}`);
  const name = `${names.company} ${label}`;
  const orgId = await createCompany(adminUser.userId, name);
  // The tier is set BEFORE the company has any data (scripts/set-tier.ts explains why).
  if (tier === "enterprise") await setTier(orgId, tier, binding);

  const marker = `${key === "karachi" ? "Karachi" : "Lahore"}${label}`;
  await insertKnownCompany(orgId, marker, scale, binding);
  const slug = marker.toLowerCase();

  return {
    key,
    name,
    orgId,
    tier,
    binding,
    marker,
    scale,
    admin: await person(names.admin, orgId, "admin", adminUser),
    member: await person(`${names.member} ${label}`, orgId, "member"),
    customerEmail: `${slug}.alpha@shop.example`,
    customerName: `${marker} Alpha Shop`,
    productName: `${marker} Rice`,
  };
}

/** `label` must be letters only: it becomes part of every marker. */
export async function setupTwoCompanies(label: string): Promise<TwoCompanies> {
  if (!/^[A-Za-z]+$/.test(label)) throw new Error("setupTwoCompanies: label must be letters only");
  const karachi = await company("karachi", label, { company: "Karachi Traders", admin: "Rosa", member: "Sam" }, "shared", "HYPERDRIVE", 1);
  const lahore = await company("lahore", label, { company: "Lahore Supplies", admin: "Ben", member: "Lee" }, "enterprise", "HYPERDRIVE_ENTERPRISE", 2);
  return { karachi, lahore };
}

/** Both directions of every attack: [name, attacker, target]. */
export type Direction = "Karachi -> Lahore" | "Lahore -> Karachi";
export const DIRECTIONS: Direction[] = ["Karachi -> Lahore", "Lahore -> Karachi"];
export function pair(c: TwoCompanies, direction: Direction): { a: Company; b: Company } {
  return direction === "Karachi -> Lahore" ? { a: c.karachi, b: c.lahore } : { a: c.lahore, b: c.karachi };
}

/** True when `text` contains company b's marker in any case (names, emails, slugs). */
export function mentions(text: string, b: Company): boolean {
  return text.toLowerCase().includes(b.marker.toLowerCase());
}

/** Every table with an org_id column in one database, from that database's own catalog. */
/**
 * Step 20: billing rows (migration 0019) live in the SHARED database for every
 * company, enterprise ones included (src/tenant.ts forBilling): they are
 * Stockroom's own record of who pays, not the company's business data. So the
 * "each company's rows only in its own database" checks leave them out; their
 * isolation is proved by row-level security (data-matrix) and test/billing.test.ts.
 */
export const SHARED_BILLING_TABLES = ["public.checkout_sessions", "public.company_plans"];

export async function orgTables(binding: TenantBinding): Promise<string[]> {
  return withOwnerDb(
    async (c) =>
      (
        await c.query<{ name: string }>(
          `SELECT DISTINCT table_schema || '.' || table_name AS name
             FROM information_schema.columns
            WHERE column_name = 'org_id' AND table_schema IN ('public', 'staging')
            ORDER BY 1`,
        )
      ).rows.map((r) => r.name).filter((name) => !SHARED_BILLING_TABLES.includes(name)),
    binding,
  );
}

/** As the OWNER acting for `orgId`: how many rows it has in each org_id table of one database. */
export async function rowCounts(orgId: string, binding: TenantBinding): Promise<Record<string, number>> {
  const tables = await orgTables(binding);
  return withOwnerTenant(
    orgId,
    async (c) => {
      const counts: Record<string, number> = {};
      // Table names come from the catalog, never from input.
      for (const t of tables) counts[t] = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE org_id = $1`, [orgId])).rows[0]!.n;
      return counts;
    },
    binding,
  );
}

/** As the owner acting for `orgId`, in its own database: how many orders it has. */
export function orderCount(c: Company): Promise<number> {
  return withOwnerTenant(
    c.orgId,
    async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1", [c.orgId])).rows[0]!.n,
    c.binding,
  );
}

/** As the owner, in the company's own database: its saved settings row (or null). */
export function settingsRow(c: Company): Promise<{ currency: string; fiscal_year_start_month: number; sales_threshold: number } | null> {
  return withOwnerTenant(
    c.orgId,
    async (db) =>
      (
        await db.query<{ currency: string; fiscal_year_start_month: number; sales_threshold: number }>(
          `SELECT currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold
             FROM public.company_settings WHERE org_id = $1`,
          [c.orgId],
        )
      ).rows[0] ?? null,
    c.binding,
  );
}

/** One of the company's real orders (id and date), read by the owner in its own database. */
export function anOrder(c: Company): Promise<{ id: string; date: string }> {
  return withOwnerTenant(
    c.orgId,
    async (db) =>
      (
        await db.query<{ id: string; date: string }>(
          "SELECT order_id::text AS id, order_date::text AS date FROM public.orders WHERE org_id = $1 ORDER BY order_id LIMIT 1",
          [c.orgId],
        )
      ).rows[0]!,
    c.binding,
  );
}
