/**
 * Step 12: small helpers for the import tests. The OWNER (test/owner-db.ts)
 * records imports and reads progress, so the consumer tests can call
 * handleImportMessage directly and deterministically, without the queue.
 */
import type { ImportBatchMessage } from "../src/imports";
import { withOwnerTenant } from "./owner-db";
import type { Company } from "./tenancy/companies";

/** A date safely in the past, so every "good" row passes the future-date check. */
export const PAST_DATE = "2026-11-02";

/** As the owner: records a running import for `userId` in the company's own database. Returns its id. */
export async function insertImport(c: Company, userId: string, totalRows: number): Promise<string> {
  const importId = crypto.randomUUID();
  await withOwnerTenant(
    c.orgId,
    (db) => db.query("INSERT INTO public.imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, $4)", [c.orgId, importId, userId, totalRows]),
    c.binding,
  );
  return importId;
}

/** One queue message body, with the envelope of `userId` in company `envelopeOrg`. */
export function messageFor(
  envelopeOrg: string,
  userId: string,
  importId: string,
  rows: Array<{ rowNo: number; cells: string[] }>,
): ImportBatchMessage {
  return { v: 1, importId, envelope: { orgId: envelopeOrg, userId, requestId: `test-${crypto.randomUUID()}` }, rows };
}

/** A good row for this company: its fixture customer and product. */
export function goodRow(c: Company, rowNo: number, quantity = 1): { rowNo: number; cells: string[] } {
  return { rowNo, cells: [c.customerEmail, PAST_DATE, c.productName, String(quantity)] };
}

export interface OwnerProgress {
  status: string | null;
  refused_reason: string | null;
  done: number;
  failed: number;
  reasons: Record<number, string>;
}

/** As the owner, in the company's own database: an import's stored state, counted. */
export function progressOf(c: Company, importId: string): Promise<OwnerProgress> {
  return withOwnerTenant(
    c.orgId,
    async (db) => {
      const head = (
        await db.query<{ status: string; refused_reason: string | null }>(
          "SELECT status, refused_reason FROM public.imports WHERE org_id = $1 AND import_id = $2::uuid",
          [c.orgId, importId],
        )
      ).rows[0];
      const done = (
        await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1 AND source_import_id = $2::uuid", [c.orgId, importId])
      ).rows[0]!.n;
      const errors = (
        await db.query<{ row_no: number; reason: string }>(
          "SELECT row_no, reason FROM public.import_row_errors WHERE org_id = $1 AND import_id = $2::uuid ORDER BY row_no",
          [c.orgId, importId],
        )
      ).rows;
      return {
        status: head?.status ?? null,
        refused_reason: head?.refused_reason ?? null,
        done,
        failed: errors.length,
        reasons: Object.fromEntries(errors.map((e) => [e.row_no, e.reason])),
      };
    },
    c.binding,
  );
}

/** As the owner: how many imports the company has recorded. */
export function importCount(c: Company): Promise<number> {
  return withOwnerTenant(
    c.orgId,
    async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.imports WHERE org_id = $1", [c.orgId])).rows[0]!.n,
    c.binding,
  );
}
