/**
 * Step 19: DataTable, rows of labelled columns. Every cell is rendered by React
 * as TEXT (customer and product names are data users typed: lesson 20.7).
 * Numbers are right-aligned; `collapsible` puts the table behind "Show as table"
 * when it repeats a chart's numbers.
 */
import type { ReactNode } from "react";
import { formatValue, type ValueKind } from "./format.ts";

export interface Column {
  key: string;
  label: string;
  kind: ValueKind;
}

export interface DataTableProps {
  title: string;
  subtitle?: string;
  columns: Column[];
  rows: Array<Record<string, string | number | null>>;
  currency?: string;
  /** Shown instead of an empty table. */
  empty?: string;
  /** Put the table behind a "Show as table" toggle. */
  collapsible?: boolean;
  /** Extra content per row, after the cells (e.g. an action button). */
  rowExtra?: (row: Record<string, string | number | null>, index: number) => ReactNode;
}

export function DataTable({ title, subtitle, columns, rows, currency, empty, collapsible, rowExtra }: DataTableProps) {
  if (rows.length === 0) {
    return (
      <div className="block">
        <h3>{title}</h3>
        <p className="sub">{empty ?? "Nothing to show."}</p>
      </div>
    );
  }
  const table = (
    <div className="table-wrap">
      <table>
        <caption>
          {title}
          {subtitle ? <span className="sub"> · {subtitle}</span> : null}
        </caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.kind === "count" || c.kind === "money" ? "num" : undefined}>
                {c.label}
              </th>
            ))}
            {rowExtra ? <th scope="col"><span className="sub">Action</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key} className={c.kind === "count" || c.kind === "money" ? "num" : undefined}>
                  {formatValue(row[c.key], c.kind, c.kind === "money" ? currency : undefined)}
                </td>
              ))}
              {rowExtra ? <td>{rowExtra(row, i)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  if (collapsible) {
    return (
      <details className="block">
        <summary>Show as table</summary>
        {table}
      </details>
    );
  }
  return <div className="block">{table}</div>;
}
