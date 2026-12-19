/**
 * Step 12: the queue CONSUMER for bulk order imports (the Worker's queue()
 * handler in src/index.ts calls handleImportBatch).
 *
 * Delivery is AT LEAST ONCE, so everything here is safe to repeat:
 *   - a row already settled (an order, or a recorded failure) is skipped;
 *   - an order is written through createOrderFromImportRow, which looks for
 *     an order already saved from this import row first, and 0014's unique
 *     index is the last guard;
 *   - a failure is recorded once (ON CONFLICT DO NOTHING).
 *
 * Each message is acked or retried ON ITS OWN, never the whole batch, so one
 * bad message can't make the good ones run again.
 *
 * Which errors retry, and which don't:
 *   ack, no retry  a bad ROW (wrong cells, unknown customer or product, a date
 *                  in the future, a value the database refuses): recorded as a
 *                  failed row with its reason; retrying can't fix it.
 *   ack, no retry  a malformed message, an import that isn't this company's
 *                  and this user's, an import already refused, or a user who
 *                  is no longer a member or admin (the import is refused).
 *   retry          anything else (Neon or Hyperdrive unreachable, a timeout,
 *                  a deadlock): the next attempt may work. After maxRetries
 *                  the message goes to the dead-letter queue, whose consumer
 *                  (below) marks its unsettled rows failed, so the import
 *                  still finishes instead of waiting forever.
 *
 * Authority at run time (AGENTS.md): before writing ANY batch, the user in the
 * message's tenant envelope is re-checked in D1 (resolveEnvelope): still a
 * member, still an admin. Removed or demoted since the import started: the
 * import is refused with a reason, and this and every later batch write nothing.
 */
import { backgroundContext } from "./identity";
import { checkImportRow, importBatchMessageSchema, storedReason, type ImportBatchMessage } from "./imports";
import { OrderInputError, createOrderFromImportRow } from "./orders";
import { QUERIES } from "./queries";
import { forTenant, resolveEnvelope, tenantLog, type TenantContext, type TenantDb, type Tier } from "./tenant";
import type { TenantBinding } from "./tenant-databases";
import { noteParentTrace, withSpan } from "./tracing";
import { NO_BACKGROUND_REASON, planAllowsBackgroundWork } from "./plan-gate";
import { deployEnvOf, resourceNames } from "./environments";


/** What happened to one message. Exported for the tests. */
export type Outcome = "ack" | "retry";

/** Handles one delivered batch: each message is acked or retried on its own. */
export async function handleImportBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  // Step 18: this Worker's own queue names (src/environments.ts), so it never
  // treats another Worker's queue as its own.
  const names = resourceNames(deployEnvOf(env));
  const deadLetters = batch.queue === names.orderImportsDlq;
  if (!deadLetters && batch.queue !== names.orderImports) {
    console.error(`import-consumer: batch from an unknown queue, ${batch.messages.length} message(s) left unacked`);
    batch.retryAll();
    return;
  }
  for (const message of batch.messages) {
    // Step 17: one span per message, linked to the request that queued it.
    const outcome = await withSpan("queue.consume", { "messaging.destination": batch.queue }, () =>
      handleImportMessage(message.body, env.AUTH_DB, deadLetters),
    );
    if (outcome === "retry") message.retry();
    else message.ack();
  }
}

/** One message. Never throws: every path ends in "ack" or "retry". */
export async function handleImportMessage(body: unknown, authDb: D1Database, deadLetters: boolean): Promise<Outcome> {
  const parsed = importBatchMessageSchema.safeParse(body);
  if (!parsed.success) {
    // Can't be tied to a company or an import, and a retry can't fix it.
    console.error("import-consumer: malformed message dropped");
    return "ack";
  }
  const message = parsed.data;
  noteParentTrace(message.traceId);
  try {
    // 1. Authority at run time: re-check the importer in D1 RIGHT NOW.
    const who = await resolveEnvelope(authDb, message.envelope);
    if (!who.ok) {
      if (who.companyDatabase) await refuseImport(message, who.companyDatabase, who.reason);
      else console.error(`org:${message.envelope.orgId} import ${message.importId}: refused (${who.reason}); nothing written`);
      return "ack";
    }
    if (who.tenant.role !== "admin") {
      await refuseImport(message, who.tenant, "the person who started it is no longer an admin of the company");
      return "ack";
    }
    // Step 20: the plan at run time. A company that cancelled while its import
    // was queued stops here, with the reason recorded, and nothing is written.
    if (!(await planAllowsBackgroundWork(backgroundContext(who.tenant)))) {
      await refuseImport(message, who.tenant, NO_BACKGROUND_REASON);
      return "ack";
    }

    // 2. One transaction for the batch, for this company only (forTenant sets
    //    app.tenant_id, so row-level security applies to every query below).
    const ctx = backgroundContext(who.tenant);
    const written = await forTenant(ctx, (db) => writeBatch(db, message, deadLetters));
    if (written === "not-this-import") tenantLog(ctx, `import ${message.importId}: not found for this company and user; nothing written`);
    return "ack";
  } catch (error) {
    // Only database or network trouble gets here: worth another attempt.
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "unknown";
    console.error(`org:${message.envelope.orgId} import ${message.importId}: batch failed (SQLSTATE ${code}), will retry`);
    return "retry";
  }
}

/** Writes one batch inside the company's transaction. */
async function writeBatch(db: TenantDb, message: ImportBatchMessage, deadLetters: boolean): Promise<"done" | "not-this-import" | "stopped"> {
  // The import must be THIS company's (RLS and WHERE org_id) AND this user's.
  const found = await db.query<{ status: string }>(QUERIES.importForWorker, [db.orgId, message.importId, message.envelope.userId]);
  if (found.length === 0) return "not-this-import";
  if (found[0]!.status !== "running") return "stopped";

  for (const { rowNo, cells } of message.rows) {
    const settled = await db.query<{ settled: boolean }>(QUERIES.importRowSettled, [db.orgId, message.importId, rowNo]);
    if (settled[0]?.settled) continue; // a redelivery: this row is already done or failed

    if (deadLetters) {
      await recordFailure(db, message.importId, rowNo, "the server gave up on this row after several tries; import it again");
      continue;
    }

    const checked = checkImportRow(cells);
    if (!checked.ok) {
      await recordFailure(db, message.importId, rowNo, checked.reason);
      continue;
    }

    // A savepoint per row: a bad row rolls back only itself, never the rows
    // before it in this batch.
    await db.query("SAVEPOINT import_row");
    try {
      const { customerEmail, orderDate, product, quantity } = checked.row;
      await createOrderFromImportRow(db, { customerEmail, orderDate, lines: [{ product, quantity }] }, message.importId, rowNo);
      await db.query("RELEASE SAVEPOINT import_row");
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT import_row");
      const reason = rowFailure(error);
      if (reason === undefined) throw error; // not the row's fault: retry the message
      await recordFailure(db, message.importId, rowNo, reason);
    }
  }
  return "done";
}

/**
 * The reason a row can't be written, or undefined when the error isn't about
 * the row (then the whole message is retried). createOrder's own messages are
 * long and advise the model; the first sentence is the reason.
 */
function rowFailure(error: unknown): string | undefined {
  if (error instanceof OrderInputError) return error.message.split(". ")[0]!;
  const code = (error as { code?: unknown })?.code;
  // Class 22 (data exception) and 23 (constraint): the database refused THIS row's values.
  if (typeof code === "string" && (code.startsWith("22") || code.startsWith("23"))) {
    return `the database refused this row (SQLSTATE ${code})`;
  }
  return undefined;
}

async function recordFailure(db: TenantDb, importId: string, rowNo: number, reason: string): Promise<void> {
  await db.query(QUERIES.importRowError, [db.orgId, importId, rowNo, storedReason(reason)]);
}

/**
 * Stops an import for good, with a reason get_import_status shows. Runs for the
 * company only (forTenant), in the company's own database. When the importer was
 * REMOVED there is no current role to act with, so this one write runs as the
 * server itself (role "member", the least): it can only mark this user's own
 * running import refused, never write an order.
 */
async function refuseImport(
  message: ImportBatchMessage,
  company: { tier: Tier; database: TenantBinding } | TenantContext,
  reason: string,
): Promise<void> {
  const identity: TenantContext = {
    orgId: message.envelope.orgId,
    userId: message.envelope.userId,
    role: "member",
    tier: company.tier,
    database: company.database,
    requestId: message.envelope.requestId,
  };
  const ctx = backgroundContext(identity);
  await forTenant(ctx, (db) => db.query(QUERIES.importRefuse, [db.orgId, message.importId, storedReason(reason), message.envelope.userId]));
  tenantLog(ctx, `import ${message.importId}: refused (authority re-check failed)`);
}
