import type { Query, TenantContext } from "./tenant.ts";
import {
  check,
  isRead,
  managers,
  type Tool,
  type Draft,
  type Line,
} from "./rules.ts";

// The server validates each individual tool shape before dispatch.
export interface Args {
  sku?: string;
  supplier?: string;
  po?: string;
  name?: string;
  notes?: string;
  query?: string;
  units?: number;
  minimum?: number;
  pack?: number;
  lead_days?: number;
  price_paisa?: number;
  reorder_point?: number;
  target?: number;
  status?: string;
  count?: number;
  expected_on_hand?: number;
  reason?: string;
  delivery?: string;
  lines?: Line[];
  from?: string;
  until?: string;
  zero_only?: boolean;
  offset?: number;
  limit?: number;
  version?: number;
  operation_id?: string;
}
export type Row = Record<string, unknown>;
export async function order(q: Query, po: string) {
  const [head] = await q(
    "select po,supplier,status,notes,approved_at from purchase_orders where po=$1",
    [po],
  );
  check(head);
  const lines = await q(
    "select sku,units,price_paisa,remaining::int,closed from open_lines where po=$1 order by sku",
    [po],
  );
  return {
    ...head,
    po,
    lines,
    total_paisa: lines.reduce(
      (sum, l) => sum + Number(l.units) * Number(l.price_paisa),
      0,
    ),
  };
}
export async function run(
  q: Query,
  t: TenantContext,
  n: Tool,
  a: Args,
  draft?: Draft,
): Promise<Row[]> {
  check(
    !managers.has(n) || t.role === "manager",
    "Manager permission required.",
  );
  const { sku, supplier, po, offset = 0 } = a;
  const dates = [a.from ?? null, a.until ?? null];
  if (a.from && a.until)
    check(a.from < a.until, "Use an exclusive end date after the start.");
  const period =
    " >= coalesce($1::date,'-infinity'::date) and LOCAL_DATE < coalesce($2::date,'infinity'::date)";
  const between = (col: string) => {
    const day = "(" + col + " at time zone 'Asia/Karachi')::date";
    return day + period.replace("LOCAL_DATE", day);
  };
  switch (n) {
    case "search_products":
      return q(
        "select sku,name,reorder_point,target from products where $1::text is null or name ilike '%'||$1||'%' or sku=$1 order by sku limit 50 offset $2",
        [a.query ?? null, offset],
      );
    case "list_suppliers":
      return q(
        "select supplier,notes from suppliers s where $1::text is null or exists(select 1 from supplier_products sp where sp.supplier=s.supplier and sku=$1) order by supplier limit 50 offset $2",
        [sku ?? null, offset],
      );
    case "get_supplier_terms":
      return q(
        "select supplier,sku,price_paisa,minimum,pack,lead_days,notes from suppliers left join supplier_products using(org_id,supplier) where supplier=$1 and ($2::text is null or sku=$2) order by sku limit 50 offset $3",
        [supplier, sku ?? null, offset],
      );
    case "get_stock_levels":
      return q(
        "select sku,name,on_hand,incoming,on_hand+incoming as position,reorder_point,target from balances where ($1::text is null or sku=$1) and (not $2 or on_hand=0) order by sku limit 50 offset $3",
        [sku ?? null, a.zero_only ?? false, offset],
      );
    case "get_stock_movements":
      return q(
        "select sku,kind,delta,reason,at from stock_movements where " +
          between("at") +
          " and sku=$3 order by at desc,id desc limit 50 offset $4",
        [...dates, sku, offset],
      );
    case "get_reorder_suggestions":
      return q(
        `select b.sku,name,on_hand,incoming,on_hand+incoming as position,reorder_point,target,
 s.supplier,s.pack,s.minimum,s.price_paisa,s.lead_days,
 (ceil(greatest(target-on_hand-incoming,coalesce(minimum,1))::numeric/coalesce(pack,1))*coalesce(pack,1))::int as suggested
 from balances b left join lateral (select * from supplier_products p where p.sku=b.sku and ($1::text is null or p.supplier=$1) order by p.price_paisa,p.supplier limit 1) s on true
 where on_hand+incoming<=reorder_point and ($1::text is null or s.supplier is not null)
 order by suggested desc,b.sku limit $2 offset $3`,
        [supplier ?? null, a.limit ?? 25, offset],
      );
    case "list_purchase_orders":
      return q(
        "select po,supplier,status,created_at from purchase_orders where $1::text is null or status=$1 order by created_at desc,po limit 50 offset $2",
        [a.status ?? null, offset],
      );
    case "get_purchase_order":
      return [await order(q, po!)];
    case "get_inventory_audit":
      return q(
        "select action,request_id,detail,at from audit_log order by id desc limit 50 offset $1",
        [offset],
      );
    case "get_inventory_dashboard": {
      const [kpi] = await q(
        `select (select count(*)::int from balances where on_hand+incoming<=reorder_point) low_stock,
 (select count(*)::int from purchase_orders where status='approved') open_orders,
 (select count(*)::int from goods_receipts where ${between("received_at")}) deliveries,
 (select coalesce(sum(units::bigint*price_paisa),0)::text from purchase_orders join purchase_order_lines using(org_id,po) where ${between("approved_at")}) approved_paisa`,
        dates,
      );
      if (kpi && t.role !== "manager") delete kpi.approved_paisa;
      return kpi ? [kpi] : [];
    }
  }
  check(
    !isRead(n) && a.operation_id,
    "Supply a stable operation ID for retries.",
  );
  // Serialize mutations within this small stockroom. Readers and other companies continue.
  await q(
    "select pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant_id'),0))",
  );
  const fingerprint = JSON.stringify([n, a]);
  const [previous] = await q<{ fingerprint: string; result: Row[] }>(
    "select fingerprint,result from idempotency_keys where actor=current_setting('app.actor') and key=$1",
    [a.operation_id],
  );
  if (previous) {
    check(
      previous.fingerprint === fingerprint,
      "Operation ID already used for different input.",
    );
    return previous.result;
  }
  let rows: Row[] = [];
  switch (n) {
    case "save_product":
      check(a.target! > a.reorder_point!, "Target must exceed reorder point.");
      rows = await q(
        "insert into products(sku,name,reorder_point,target) values($1,$2,$3,$4) on conflict(org_id,sku) do update set name=$2,reorder_point=$3,target=$4 returning sku,name,reorder_point,target",
        [sku, a.name, a.reorder_point, a.target],
      );
      break;
    case "save_supplier":
      rows = await q(
        "insert into suppliers(supplier,notes) values($1,$2) on conflict(org_id,supplier) do update set notes=$2 returning supplier,notes",
        [supplier, a.notes],
      );
      break;
    case "set_supplier_product":
      rows = await q(
        "insert into supplier_products(supplier,sku,price_paisa,minimum,pack,lead_days) values($1,$2,$3,$4,$5,$6) on conflict(org_id,supplier,sku) do update set price_paisa=$3,minimum=$4,pack=$5,lead_days=$6 returning supplier,sku,price_paisa,minimum,pack,lead_days",
        [supplier, sku, a.price_paisa, a.minimum, a.pack, a.lead_days],
      );
      break;
    case "record_stock_issue":
    case "adjust_stock": {
      const [stock] = await q("select on_hand from balances where sku=$1", [
        sku,
      ]);
      check(stock);
      const current = Number(stock.on_hand);
      if (n === "adjust_stock")
        check(
          current === a.expected_on_hand,
          "Stock changed. Review the new count.",
        );
      const delta = n === "adjust_stock" ? a.count! - current : -a.units!;
      check(current + delta >= 0, "Insufficient stock. Check the balance.");
      await q(
        "insert into stock_movements(sku,delta,kind,reason) values($1,$2,$3,$4)",
        [sku, delta, n === "adjust_stock" ? "correction" : "issue", a.reason],
      );
      rows = [{ sku, delta, on_hand: current + delta }];
      break;
    }
    case "submit_purchase_order": {
      check(draft?.supplier && draft.lines.length, "Load a non-empty draft.");
      const id = "PO-" + crypto.randomUUID();
      await q(
        "insert into purchase_orders(po,supplier,notes) values($1,$2,$3)",
        [id, draft.supplier, a.notes],
      );
      for (const l of draft.lines) {
        const [price] = await q(
          "select * from supplier_products where supplier=$1 and sku=$2",
          [draft.supplier, l.sku],
        );
        check(price);
        check(
          l.units >= Number(price.minimum) &&
            l.units % Number(price.pack) === 0,
          "Review the minimum and pack size.",
        );
        await q(
          "insert into purchase_order_lines(po,sku,units,price_paisa) values($1,$2,$3,$4)",
          [id, l.sku, l.units, price.price_paisa],
        );
      }
      rows = [await order(q, id)];
      break;
    }
    case "approve_purchase_order":
    case "reject_purchase_order":
    case "close_purchase_order":
    case "receive_purchase_order": {
      const [head] = await q(
        "select status from purchase_orders where po=$1 for update",
        [po],
      );
      check(head);
      if (n === "approve_purchase_order" || n === "reject_purchase_order") {
        check(
          head.status === "pending",
          "Refresh the order. Only pending orders can be decided.",
        );
        if (n === "approve_purchase_order") {
          const conflict = await q(
            "select 1 from balances join purchase_order_lines using(org_id,sku) where po=$1 and on_hand+incoming>reorder_point",
            [po],
          );
          check(
            !conflict.length,
            "Current stock and incoming units cover a line. Review outstanding orders.",
          );
          await q(
            "update purchase_orders set status='approved',approved_at=now() where po=$1",
            [po],
          );
        } else
          await q("update purchase_orders set status='rejected' where po=$1", [
            po,
          ]);
      } else {
        check(
          head.status === "approved",
          "Refresh the order. Only open approved lines may change.",
        );
        if (n === "close_purchase_order") {
          const changed = await q(
            "update purchase_order_lines set closed=true where po=$1 and sku=$2 and not closed and exists(select 1 from open_lines where po=$1 and sku=$2 and remaining>0) returning sku",
            [po, sku],
          );
          check(changed.length);
        } else {
          const inserted = await q(
            "insert into goods_receipts(po,delivery) values($1,$2) on conflict do nothing returning delivery",
            [po, a.delivery],
          );
          check(inserted.length, "Delivery already recorded. Review receipts.");
          for (const l of a.lines!) {
            const [line] = await q(
              "select remaining from open_lines where po=$1 and sku=$2 and not closed",
              [po, l.sku],
            );
            check(
              line && l.units <= Number(line.remaining),
              "Unknown line or excessive quantity. Refresh the order.",
            );
            await q(
              "insert into goods_receipt_lines(po,delivery,sku,units) values($1,$2,$3,$4)",
              [po, a.delivery, l.sku, l.units],
            );
            await q(
              "insert into stock_movements(sku,delta,kind,reason) values($1,$2,'receipt',$3)",
              [l.sku, l.units, po + " / " + a.delivery],
            );
          }
        }
        await q(
          `update purchase_orders set status=case when exists(select from open_lines where po=$1 and closed) then 'closed' else 'received' end
 where po=$1 and not exists(select from open_lines where po=$1 and not closed and remaining>0)`,
          [po],
        );
      }
      rows = [await order(q, po!)];
      break;
    }
    default:
      throw Error("Unrouted mutation");
  }
  await q("insert into audit_log(action,request_id,detail) values($1,$2,$3)", [
    n,
    t.requestId,
    JSON.stringify({
      sku,
      po: po ?? rows[0]?.po,
      reason: a.reason,
      delivery: a.delivery,
    }),
  ]);
  await q(
    "insert into idempotency_keys(key,fingerprint,result) values($1,$2,$3)",
    [a.operation_id, fingerprint, JSON.stringify(rows)],
  );
  return rows;
}
