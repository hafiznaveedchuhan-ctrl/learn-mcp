/**
 * Step 19: renders ONE dashboard block from the approved list
 * (src/dashboard-schema.ts). Each block is parsed again here: the server
 * already checked it, but the widget doesn't trust a shape it didn't check.
 * A block that doesn't parse (an unknown type, a missing field) is shown as
 * plain text, never guessed at and never as HTML (practice question 13).
 */
import { blockSchema, type Block, type KpiBlock } from "../../../src/dashboard-schema.ts";
import { BarChart } from "./BarChart.tsx";
import { DataTable } from "./DataTable.tsx";
import { KpiRow } from "./KpiCard.tsx";

export function TextBlock({ text }: { text: string }) {
  return <p className="block">{text}</p>;
}

/** What an unrecognised block says: its type if it has one, never its content. */
function unknownBlockText(raw: unknown): string {
  const type = raw && typeof raw === "object" && typeof (raw as { type?: unknown }).type === "string" ? (raw as { type: string }).type : "unknown";
  return `This part of the dashboard (type "${type.slice(0, 30)}") can't be shown here.`;
}

export function BlockView({ block, currency }: { block: Block; currency?: string }) {
  switch (block.type) {
    case "kpi":
      return <KpiRow cards={[block]} currency={currency} />;
    case "table":
      return <DataTable {...block} currency={currency} />;
    case "chart":
      return <BarChart {...block} currency={currency} />;
    case "text":
      return <TextBlock text={block.text} />;
  }
}

/**
 * A list of blocks, as the server sent them. Consecutive KPI blocks share one
 * row of cards; anything that fails the schema becomes a short text line.
 */
export function Blocks({ blocks, currency }: { blocks: unknown[]; currency?: string }) {
  const out: React.ReactNode[] = [];
  let kpis: KpiBlock[] = [];
  const flush = () => {
    if (kpis.length > 0) out.push(<KpiRow key={`kpis-${out.length}`} cards={kpis} currency={currency} />);
    kpis = [];
  };
  blocks.forEach((raw, i) => {
    const parsed = blockSchema.safeParse(raw);
    if (!parsed.success) {
      flush();
      out.push(<TextBlock key={i} text={unknownBlockText(raw)} />);
      return;
    }
    if (parsed.data.type === "kpi") {
      kpis.push(parsed.data);
      return;
    }
    flush();
    out.push(<BlockView key={i} block={parsed.data} currency={currency} />);
  });
  flush();
  return <>{out}</>;
}
