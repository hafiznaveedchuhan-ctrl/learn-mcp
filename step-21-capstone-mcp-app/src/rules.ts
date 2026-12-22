import { z } from "zod";
export const sku = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9_-]+$/);
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  // Checked in code, not as a JSON Schema "pattern": ChatGPT imports a tool
  // list with a Python-style regex engine, which cannot compile \p{L}, and then
  // shows "No tools available" (step 21 VERIFICATION.md). Same rule, same error.
  .refine((s) => /^[\p{L}\p{N} ._&-]+$/u.test(s), {
    message: "Use letters, digits, spaces and . _ & - only.",
  });
const number = z.int().min(0).max(1000000),
  units = z.int().min(1).max(1000000),
  reason = z.string().trim().min(2).max(240);
const page = { offset: z.int().min(0).max(100000).default(0) };
const range = { from: z.iso.date().optional(), until: z.iso.date().optional() };
const po = { po: label },
  supplier = { supplier: label },
  line = z.strictObject({ sku, units });
export const inputs = {
  search_products: { query: label.optional(), ...page },
  save_product: { sku, name: label, reorder_point: number, target: units },
  list_suppliers: { sku: sku.optional(), ...page },
  get_supplier_terms: { ...supplier, sku: sku.optional(), ...page },
  save_supplier: { ...supplier, notes: z.string().max(500).default("") },
  set_supplier_product: {
    ...supplier,
    sku,
    price_paisa: z.int().min(1).max(10000000),
    minimum: units,
    pack: units,
    lead_days: number,
  },
  get_stock_levels: {
    sku: sku.optional(),
    zero_only: z.boolean().default(false),
    ...page,
  },
  get_stock_movements: { sku, ...range, ...page },
  get_reorder_suggestions: {
    supplier: label.optional(),
    limit: z.int().min(1).max(50).default(25),
    ...page,
  },
  record_stock_issue: { sku, units, reason },
  adjust_stock: { sku, count: number, expected_on_hand: number, reason },
  get_purchase_draft: {},
  set_draft_line: { ...supplier, sku, units: number, version: number },
  clear_purchase_draft: { version: number },
  submit_purchase_order: {
    version: number,
    notes: z.string().max(500).default(""),
  },
  list_purchase_orders: {
    status: z
      .enum(["pending", "approved", "closed", "received", "rejected"])
      .optional(),
    ...page,
  },
  get_purchase_order: po,
  approve_purchase_order: po,
  reject_purchase_order: { ...po, reason },
  close_purchase_order: { ...po, sku, reason },
  receive_purchase_order: {
    ...po,
    delivery: label,
    lines: z.array(line).min(1).max(25),
  },
  get_inventory_dashboard: range,
  get_inventory_audit: page,
};
export type Tool = keyof typeof inputs;
export const managers = new Set<Tool>([
  "save_product",
  "save_supplier",
  "set_supplier_product",
  "adjust_stock",
  "approve_purchase_order",
  "reject_purchase_order",
  "close_purchase_order",
  "get_inventory_audit",
]);
export const isRead = (name: Tool) => /^(get|list|search)_/.test(name);
export const confirms = (n: Tool) =>
  !isRead(n) &&
  ![
    "receive_purchase_order",
    "submit_purchase_order",
    "set_draft_line",
  ].includes(n);
export class Problem extends Error {}
export function check(
  ok: unknown,
  message = "Record not found. Refresh and try again.",
): asserts ok {
  if (!ok) throw new Problem(message);
}
export function suggest(
  onHand: number,
  incoming: number,
  point: number,
  target: number,
  minimum = 1,
  pack = 1,
) {
  const position = onHand + incoming;
  return position > point
    ? 0
    : Math.ceil(Math.max(minimum, target - position) / pack) * pack;
}
export type Line = z.infer<typeof line>;
export type Draft = {
  version: number;
  lines: Line[];
  supplier?: string;
  updated: number;
  pending?: string;
};
export const week = 7 * 86400000;
export function edit(
  d: Draft,
  change: { supplier: string; sku: string; units: number; version: number },
) {
  check(
    change.version === d.version && !d.pending,
    "Draft changed or submitting. Reload before editing.",
  );
  check(
    !d.lines.length || d.supplier === change.supplier,
    "Submit or clear the current supplier first.",
  );
  const lines = d.lines.filter((l) => l.sku !== change.sku);
  if (change.units) lines.push({ sku: change.sku, units: change.units });
  check(lines.length <= 25, "Split into orders of at most 25 lines.");
  return {
    supplier: change.supplier,
    lines,
    version: d.version + 1,
    updated: Date.now(),
  };
}
