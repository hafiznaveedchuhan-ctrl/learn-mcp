import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  useHostApp,
  toResultView,
  type ToolResultView,
} from "../shared/host.ts";
import "./style.css";

type Row = Record<string, string | number | boolean | Row[] | null>;
type Data = { manager: boolean; screen: string; tool: string; rows: Row[] };
const money = (v: unknown) =>
  new Intl.NumberFormat("en-PK", {
    style: "currency",
    currency: "PKR",
    currencyDisplay: "code",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(v) / 100);
const label = (s: string) =>
  s === "sku"
    ? "SKU"
    : s === "po"
      ? "PO"
      : s.replaceAll("_", " ").replace("paisa", "").trim();
function Table({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState("");
  const columns = Object.keys(rows[0] ?? {});
  if (columns.includes("suggested")) {
    columns.splice(columns.indexOf("suggested"), 1);
    columns.splice(2, 0, "suggested");
  }
  const cols = columns.filter(
    (k) => !["lines", "pending", "updated"].includes(k),
  );
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {cols.map((k) => (
              <th key={k}>
                <button onClick={() => setSort(k)}>{label(k)}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...rows]
            .sort((a, b) =>
              !sort
                ? 0
                : String(a[sort]).localeCompare(String(b[sort]), "en", {
                    numeric: true,
                  }),
            )
            .map((r, i) => (
              <tr key={i}>
                {cols.map((k) => (
                  <td
                    key={k}
                    className={
                      [
                        "name",
                        "notes",
                        "reason",
                        "supplier",
                        "detail",
                        "po",
                      ].includes(k)
                        ? "wrap"
                        : ""
                    }
                  >
                    {k.endsWith("paisa") && r[k] != null
                      ? money(r[k])
                      : String(r[k] ?? "-")}
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
function Inventory() {
  const { app, toolResult, connectError } = useHostApp("Stockroom Inventory");
  const [result, setResult] = useState<ToolResultView>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState("");
  useEffect(() => {
    setPending(undefined);
    setResult(toolResult);
    setError("");
    setFilter("");
  }, [toolResult]);
  const [pending, setPending] = useState<{
    name: string;
    args: Record<string, unknown>;
    message: string;
  }>();
  const [choice, select] = useState<Row>();
  const data = result?.structuredContent as Data | undefined;
  async function call(name: string, args: Record<string, unknown> = {}) {
    if (!app || busy) return;
    setBusy(true);
    setError("");
    try {
      const view = toResultView(
        await app.callServerTool({ name, arguments: args }),
      );
      const confirmation = view.structuredContent as
        { confirmation_token?: string; message?: string } | undefined;
      if (view.isError && confirmation?.confirmation_token) {
        setPending({
          name,
          args: {
            ...args,
            confirmation_token: confirmation.confirmation_token,
          },
          message: confirmation.message ?? "Review this action.",
        });
        return;
      }
      setPending(undefined);
      if (view.isError || !(view.structuredContent as Data)?.rows) {
        setError(
          view.text.includes("confirmation_token")
            ? "Confirm this action in chat after reviewing the order."
            : view.text || "Complete confirmation in chat.",
        );
        return;
      }
      setResult(view);
      setFilter("");
    } catch {
      setError("Unable to reach Stockroom. Check the record before retrying.");
    } finally {
      setBusy(false);
    }
  }
  if (connectError || result?.isError || !data?.rows)
    return (
      <p role="status">
        {connectError ||
          (result?.text.includes("confirmation_token")
            ? "Complete the confirmation in chat."
            : result?.text) ||
          "Loading inventory..."}
      </p>
    );
  const rows = data.rows,
    r = rows[0],
    draft = data.tool.includes("draft");
  const visible = rows.filter((x) =>
    JSON.stringify(x).toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <section aria-busy={busy}>
      <header>STOCKROOM / INVENTORY</header>
      <h2>
        {draft
          ? "Private purchase draft"
          : label(data.tool.replace(/^get_/, "")).replace(
              "suggestions",
              "review",
            )}
      </h2>
      {error && <p role="alert">{error}</p>}
      {pending && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void call(pending.name, {
              ...pending.args,
              confirm_text: new FormData(e.currentTarget).get("confirm"),
            });
          }}
        >
          <label>
            {pending.message}
            <input required name="confirm" autoComplete="off" />
          </label>
          <button disabled={busy}>Confirm</button>
          <button type="button" onClick={() => setPending(undefined)}>
            Cancel
          </button>
        </form>
      )}
      <fieldset disabled={busy || !app || !!pending}>
        {data.screen === "dashboard" && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void call(
                  data.tool,
                  Object.fromEntries(new FormData(e.currentTarget)),
                );
              }}
            >
              <label>
                From <input required name="from" type="date" />
              </label>
              <label>
                Until (exclusive) <input required name="until" type="date" />
              </label>
              <button>Apply</button>
            </form>
            <div className="grid">
              {Object.entries(r ?? {}).map(([k, v]) => (
                <article key={k}>
                  {label(k)}
                  <strong>{k.endsWith("paisa") ? money(v) : String(v)}</strong>
                </article>
              ))}
            </div>
            <button onClick={() => call("get_reorder_suggestions")}>
              Review shortages
            </button>
          </>
        )}
        {data.screen !== "dashboard" && (
          <>
            {rows.length > 1 && (
              <input
                aria-label="Filter current page"
                placeholder="Filter this page"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
            {!visible.length ? (
              <p>No matching records.</p>
            ) : (
              <Table rows={visible} />
            )}
            {data.screen === "stock" &&
              data.tool !== "get_reorder_suggestions" && (
                <button onClick={() => call("get_reorder_suggestions")}>
                  Check replenishment
                </button>
              )}
            {data.tool === "get_reorder_suggestions" &&
              visible.map((x) => (
                <div key={String(x.sku)}>
                  {x.supplier ? (
                    <button
                      onClick={() => {
                        select(x);
                        void call("get_purchase_draft");
                      }}
                    >
                      Prepare {String(x.sku)} with {String(x.supplier)}
                    </button>
                  ) : (
                    <p>
                      Ask a manager to assign a supplier for {String(x.sku)}.
                    </p>
                  )}
                </div>
              ))}
            {draft && r && (
              <>
                <Table rows={r.lines as Row[]} />
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void call("set_draft_line", {
                      supplier: f.get("supplier"),
                      sku: f.get("sku"),
                      units: Number(f.get("units")),
                      version: r.version,
                    });
                  }}
                >
                  <label>
                    Supplier
                    <input
                      name="supplier"
                      required
                      defaultValue={String(
                        r.supplier ?? choice?.supplier ?? "",
                      )}
                    />
                  </label>
                  <label>
                    SKU
                    <input
                      name="sku"
                      defaultValue={String(choice?.sku ?? "")}
                      required
                    />
                  </label>
                  <label>
                    Units
                    <input
                      name="units"
                      defaultValue={String(choice?.suggested ?? "")}
                      required
                      type="number"
                      min="0"
                    />
                  </label>
                  <button>Save line</button>
                </form>
                <button
                  disabled={!(r.lines as Row[]).length}
                  onClick={() =>
                    call("submit_purchase_order", { version: r.version })
                  }
                >
                  Submit for manager review
                </button>
              </>
            )}
            {data.screen === "order" &&
              visible.map((x) => (
                <article key={String(x.po)}>
                  {!x.lines ? (
                    <button
                      onClick={() => call("get_purchase_order", { po: x.po })}
                    >
                      Open {String(x.po)}
                    </button>
                  ) : (
                    <>
                      <Table rows={x.lines as Row[]} />
                      {data.manager && x.status === "pending" && (
                        <>
                          <button
                            onClick={() =>
                              call("approve_purchase_order", {
                                po: x.po,
                                operation_id: crypto.randomUUID(),
                              })
                            }
                          >
                            Review approval - {money(x.total_paisa)}
                          </button>
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void call("reject_purchase_order", {
                                po: x.po,
                                reason: new FormData(e.currentTarget).get(
                                  "reason",
                                ),
                                operation_id: crypto.randomUUID(),
                              });
                            }}
                          >
                            <input
                              aria-label="Rejection reason"
                              required
                              name="reason"
                              placeholder="Reason"
                            />
                            <button>Review rejection</button>
                          </form>
                        </>
                      )}
                      {x.status === "approved" && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const f = new FormData(e.currentTarget);
                            void call("receive_purchase_order", {
                              po: x.po,
                              delivery: f.get("delivery"),
                              lines: [
                                {
                                  sku: f.get("sku"),
                                  units: Number(f.get("units")),
                                },
                              ],
                              operation_id: crypto.randomUUID(),
                            });
                          }}
                        >
                          <input
                            name="delivery"
                            aria-label="Unique delivery reference"
                            placeholder="Delivery reference"
                            required
                          />
                          <input
                            name="sku"
                            aria-label="Received SKU"
                            placeholder="SKU"
                            required
                          />
                          <input
                            type="number"
                            aria-label="Received quantity"
                            name="units"
                            min="1"
                            required
                          />
                          <button>Receive line</button>
                        </form>
                      )}
                    </>
                  )}
                </article>
              ))}
          </>
        )}
      </fieldset>
    </section>
  );
}
createRoot(document.getElementById("root")!).render(<Inventory />);
