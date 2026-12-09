/**
 * Step 09: the ONE place the server knows about its MCP Apps widgets.
 *
 * Each widget is a React app built by `npm run build:widgets` into ONE
 * self-contained HTML file (widgets/dist/<name>.html). Wrangler bundles the
 * import below as a string (its default "Text" module rule for *.html), so the
 * Worker serves it without a filesystem.
 *
 * The HTML is the SAME static page for every company: it holds no data. The
 * data reaches the widget only through the tool result, from a tool that read
 * it as the signed-in user's company (forTenant). So the resource itself
 * needs no tenant check, and test/widgets-orders.test.ts proves both
 * companies get byte-identical pages.
 *
 * No _meta.ui.csp is declared, so the host's default applies: the page may
 * load nothing from outside. It needs nothing from outside.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import ordersTableHtml from "../widgets/dist/orders-table.html";

/** The orders table, shown with list_orders results. */
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";

/** Every widget resource, in a fixed order (test/tenancy/surfaces.test.ts S1 lists exactly these). */
export const WIDGET_URIS = [ORDERS_TABLE_URI] as const;

export function registerWidgetResources(server: McpServer): void {
  registerAppResource(
    server,
    "Orders table",
    ORDERS_TABLE_URI,
    { description: "Interactive table of the company's orders, shown with list_orders results." },
    async () => ({
      contents: [{ uri: ORDERS_TABLE_URI, mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }],
    }),
  );
}
