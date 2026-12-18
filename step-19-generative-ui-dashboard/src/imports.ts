/**
 * Step 12: bulk order imports through Cloudflare Queues.
 *
 *   bulk_import_orders (src/server.ts)      the PRODUCER: checks the CSV's header and
 *     size, records the import in Neon (0014), sends the rows in batches of 50
 *     to the order-imports queue, and answers at once with the import id.
 *   handleImportBatch (src/import-consumer.ts)  the CONSUMER: writes each row as
 *     one order, at most once, and records the rows that fail with a reason.
 *   get_import_status (src/server.ts)       reads progress, COUNTED from Neon.
 *
 * This file holds what both sides share: the limits, the CSV parser, the queue
 * message's schema and the per-row check.
 *
 * Every message carries the tenant envelope (src/tenant.ts) copied from the
 * verified request, never from the CSV: a CSV has no say over which company or
 * user its rows are written for (the header refuses any extra column).
 */
import { z } from "zod";
import { todayUtc } from "./orders";
import { QUERIES } from "./queries";
import type { TenantDb } from "./tenant";
import { traceIdSchema } from "./tracing";
import { asUserData } from "./user-data";

/** The only accepted header, in this order. No company, org or user column can exist. */
export const IMPORT_COLUMNS = ["customer_email", "order_date", "product", "quantity"] as const;
export const IMPORT_HEADER = IMPORT_COLUMNS.join(",");

/** The CSV travels as text inside the tool call (so through the model's context): keep it small. */
export const MAX_IMPORT_BYTES = 100_000;
export const MAX_IMPORT_ROWS = 1000;
/** Rows per queue message (README prompt 4). 50 short rows stay far under the 128 KB message limit. */
export const IMPORT_BATCH_ROWS = 50;
/** How many failures get_import_status lists; the rest are only counted. */
export const MAX_LISTED_FAILURES = 10;
/** A failure reason is stored and shown, so it stays short (0014 checks <= 300). */
const MAX_REASON = 300;
/** Cell text quoted in a reason is cut to this length. */
const MAX_QUOTED_CELL = 60;

// ---------------------------------------------------------------------------
// The queue message
// ---------------------------------------------------------------------------

const envelopeSchema = z.strictObject({
  orgId: z.string().min(1).max(64),
  userId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(64),
});

/**
 * One queue message: one batch of up to 50 rows of one import. The cells are
 * kept as raw text, and the CONSUMER checks each row, so a bad row becomes a
 * failed row with a reason in get_import_status instead of a refused import.
 */
export const importBatchMessageSchema = z.strictObject({
  v: z.literal(1),
  importId: z.uuid(),
  envelope: envelopeSchema,
  // Step 17: the starting request's trace id (src/tracing.ts). Optional, so
  // messages queued before step 17 still parse.
  traceId: traceIdSchema.optional(),
  rows: z
    .array(z.strictObject({ rowNo: z.number().int().min(1).max(MAX_IMPORT_ROWS), cells: z.array(z.string().max(1000)).max(20) }))
    .min(1)
    .max(IMPORT_BATCH_ROWS),
});
export type ImportBatchMessage = z.infer<typeof importBatchMessageSchema>;

// ---------------------------------------------------------------------------
// The CSV
// ---------------------------------------------------------------------------

export type ParsedCsv = { ok: true; rows: Array<{ rowNo: number; cells: string[] }> } | { ok: false; error: string };

/**
 * Splits CSV text into rows of cells. Handles the usual CSV quoting ("a,b" and
 * "" for a quote inside a quoted cell) on one line; a cell can't span lines.
 * Blank lines are skipped. Row numbers count data rows from 1 (the header is
 * not a row), so "row 3" is the third order in the file.
 */
export function parseImportCsv(csv: string): ParsedCsv {
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: `The CSV is ${bytes} bytes; the limit is ${MAX_IMPORT_BYTES} bytes per import. Split it into smaller imports.`,
    };
  }
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) return { ok: false, error: `The CSV is empty. Its first line must be the header: ${IMPORT_HEADER}` };

  const header = splitCsvLine(lines[0]!.replace(/^﻿/, ""));
  const normalized = header?.map((h) => h.trim().toLowerCase());
  if (!normalized || normalized.join(",") !== IMPORT_HEADER) {
    return {
      ok: false,
      error:
        `The first line must be exactly this header: ${IMPORT_HEADER} (no other columns: the company and the ` +
        "user always come from the signed-in connection, never from the file). Nothing was imported.",
    };
  }

  const data = lines.slice(1);
  if (data.length === 0) return { ok: false, error: "The CSV has a header but no rows. Nothing was imported." };
  if (data.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `The CSV has ${data.length} rows; the limit is ${MAX_IMPORT_ROWS} per import. Split it into smaller imports.`,
    };
  }
  // A line with broken quoting becomes a one-cell row: the consumer reports it
  // as a failed row ("expected 4 cells"), like any other bad row.
  return { ok: true, rows: data.map((line, i) => ({ rowNo: i + 1, cells: splitCsvLine(line) ?? [line] })) };
}

/** One CSV line into cells, or undefined if a quote is never closed. */
function splitCsvLine(line: string): string[] | undefined {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (quoted) return undefined;
  cells.push(cell);
  return cells;
}

/** The rows in batches of IMPORT_BATCH_ROWS, in file order. */
export function toBatches<T>(rows: T[]): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_ROWS) batches.push(rows.slice(i, i + IMPORT_BATCH_ROWS));
  return batches;
}

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

export interface ImportRow {
  customerEmail: string;
  orderDate: string;
  product: string;
  quantity: number;
}

const rowSchema = z.object({
  customer_email: z.email().max(254),
  order_date: z.iso.date(),
  product: z.string().min(1).max(100),
  quantity: z.coerce.number().int().min(1).max(1000),
});

/**
 * Checks one row with the same rules as create_order. Returns the order to
 * write, or the reason the row fails (short, user text quoted as data).
 */
export function checkImportRow(cells: string[]): { ok: true; row: ImportRow } | { ok: false; reason: string } {
  if (cells.length !== IMPORT_COLUMNS.length) {
    return { ok: false, reason: `expected ${IMPORT_COLUMNS.length} cells (${IMPORT_HEADER}), found ${cells.length}` };
  }
  const [customer_email, order_date, product, quantity] = cells.map((c) => c.trim()) as [string, string, string, string];
  const parsed = rowSchema.safeParse({ customer_email, order_date, product, quantity: quantity === "" ? Number.NaN : quantity });
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "row");
    const values: Record<string, string> = { customer_email, order_date, product, quantity };
    const shown = values[field] ?? "";
    return { ok: false, reason: `${field} ${quote(shown)} is not valid (${FIELD_RULES[field] ?? "check the value"})` };
  }
  const today = todayUtc();
  if (parsed.data.order_date > today) {
    return { ok: false, reason: `order_date ${parsed.data.order_date} is in the future (today is ${today} in UTC)` };
  }
  return {
    ok: true,
    row: {
      customerEmail: parsed.data.customer_email,
      orderDate: parsed.data.order_date,
      product: parsed.data.product,
      quantity: parsed.data.quantity,
    },
  };
}

const FIELD_RULES: Record<string, string> = {
  customer_email: "an email address",
  order_date: "a real date as YYYY-MM-DD",
  product: "an exact product name, 1 to 100 characters",
  quantity: "a whole number from 1 to 1000",
};

/** Cell text in a reason: cut short and marked as user data. */
export function quote(text: string): string {
  const cut = text.length > MAX_QUOTED_CELL ? `${text.slice(0, MAX_QUOTED_CELL)}…` : text;
  return asUserData(cut);
}

/** A reason as stored (0014 allows 1 to 300 characters). */
export function storedReason(reason: string): string {
  const trimmed = reason.trim() || "the row could not be imported";
  return trimmed.length > MAX_REASON ? `${trimmed.slice(0, MAX_REASON - 1)}…` : trimmed;
}

// ---------------------------------------------------------------------------
// The imports table (0014), for the tools. Each runs inside forTenant().
// ---------------------------------------------------------------------------

/** Records a new running import for the signed-in user. */
export async function recordImport(db: TenantDb, importId: string, userId: string, totalRows: number): Promise<void> {
  await db.query(QUERIES.importInsert, [db.orgId, importId, userId, totalRows]);
}

/** Stops this user's running import for good, with a reason get_import_status shows. */
export async function refuseImport(db: TenantDb, importId: string, userId: string, reason: string): Promise<void> {
  await db.query(QUERIES.importRefuse, [db.orgId, importId, storedReason(reason), userId]);
}

export interface ImportProgress {
  status: "running" | "finished" | "refused";
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  refused_reason: string | null;
  failures: Array<{ row: number; reason: string }>;
  more_failures: number;
}

/**
 * One of THIS company's imports, or undefined (another company's import and an
 * id that doesn't exist look the same). Progress is COUNTED, so a redelivered
 * message can never make it look further along than it is.
 */
export async function readImportProgress(db: TenantDb, importId: string): Promise<ImportProgress | undefined> {
  const rows = await db.query<{ status: string; total_rows: number; refused_reason: string | null; rows_done: number; rows_failed: number }>(
    QUERIES.importStatus,
    [db.orgId, importId],
  );
  const head = rows[0];
  if (!head) return undefined;
  const failures = await db.query<{ row_no: number; reason: string }>(QUERIES.importFailures, [db.orgId, importId, MAX_LISTED_FAILURES]);
  const settled = head.rows_done + head.rows_failed;
  return {
    status: head.status === "refused" ? "refused" : settled >= head.total_rows ? "finished" : "running",
    total_rows: head.total_rows,
    rows_done: head.rows_done,
    rows_failed: head.rows_failed,
    refused_reason: head.refused_reason,
    failures: failures.map((f) => ({ row: f.row_no, reason: f.reason })),
    more_failures: Math.max(0, head.rows_failed - failures.length),
  };
}
