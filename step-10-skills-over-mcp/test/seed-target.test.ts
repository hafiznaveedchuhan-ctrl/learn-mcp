/**
 * Step 07, Phase G: the seed script puts a company's sample data in the
 * database its TIER routes to (scripts/seed.ts seedDatabaseFor), and can tell
 * whether a company already has rows in a database (companyRowCount, the
 * guard in scripts/seed-company.ts against splitting one company's data).
 *
 * Runs on the test databases (stockroom_test, stockroom_test_enterprise) as
 * the owner, like the real script (which uses the owner's string).
 */
import { describe, expect, it } from "vitest";
import { companyRowCount, seedCompany, seedDatabaseFor } from "../scripts/seed.ts";
import { TENANT_DATABASES } from "../src/tenant-databases";
import { withOwnerDb } from "./owner-db";
import { rowCounts } from "./tenancy/companies";

/** A fresh company id shaped like a Better Auth id. */
const newOrgId = (label: string) => `${label}${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 40);

describe("seeding by tier", () => {
  it("S1. the tier picks the database from the registry; anything else is refused", () => {
    expect(seedDatabaseFor("shared")).toEqual({ binding: "HYPERDRIVE", database: "neondb" });
    expect(seedDatabaseFor("enterprise")).toEqual({ binding: "HYPERDRIVE_ENTERPRISE", database: "stockroom_enterprise" });
    for (const tier of ["shared", "enterprise"] as const) {
      const { binding, database } = seedDatabaseFor(tier);
      expect(TENANT_DATABASES[binding]).toMatchObject({ tier, database });
    }
    for (const bad of ["Enterprise", "", "HYPERDRIVE", "dedicated", "shared "]) {
      expect(() => seedDatabaseFor(bad), JSON.stringify(bad)).toThrow(/must be "shared" or "enterprise"/);
    }
  });

  it("S2. an enterprise company is seeded into the enterprise database, and nothing lands in the shared one", async () => {
    const org = newOrgId("seedent");
    const { database, inserted } = await withOwnerDb(async (c) => {
      const name = (await c.query<{ name: string }>("SELECT current_database() AS name")).rows[0]!.name;
      return { database: name, inserted: await seedCompany(c, org) };
    }, "HYPERDRIVE_ENTERPRISE");

    expect(database).toBe("stockroom_test_enterprise");
    expect(inserted.orders).toBeGreaterThan(0);
    expect(inserted.flat_sales).toBeGreaterThan(0);

    // Not a single row of this company in ANY org_id table of the shared test database.
    const shared = await rowCounts(org, "HYPERDRIVE");
    expect(Object.keys(shared).length).toBeGreaterThanOrEqual(7);
    expect(Object.entries(shared).filter(([, n]) => n !== 0)).toEqual([]);

    // Safe to run twice.
    const again = await withOwnerDb((c) => seedCompany(c, org), "HYPERDRIVE_ENTERPRISE");
    expect(Object.values(again).every((n) => n === 0)).toBe(true);
  }, 120_000);

  it("S3. companyRowCount sees a company's rows only in the database that holds them (the guard's check)", async () => {
    const org = newOrgId("seedguard");
    expect(await withOwnerDb((c) => companyRowCount(c, org), "HYPERDRIVE")).toBe(0);

    await withOwnerDb((c) => seedCompany(c, org), "HYPERDRIVE");
    expect(await withOwnerDb((c) => companyRowCount(c, org), "HYPERDRIVE")).toBeGreaterThan(0);
    // The OTHER database has none: seeding it as "enterprise" would be refused only if it did.
    expect(await withOwnerDb((c) => companyRowCount(c, org), "HYPERDRIVE_ENTERPRISE")).toBe(0);
    // A bad id is refused before any SQL runs.
    await expect(withOwnerDb((c) => companyRowCount(c, "x'; DROP TABLE orders; --"), "HYPERDRIVE")).rejects.toThrow(/does not look like a company id/);
  }, 120_000);
});
