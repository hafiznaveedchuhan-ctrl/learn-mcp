/**
 * Step 09: the ONE place the server knows about its MCP Apps widgets.
 *
 * Each widget is a React app built by `npm run build:widgets` into ONE
 * self-contained HTML file (widgets/dist/<name>.html). The Worker build bundles the
 * import below as a string (Vite's "?raw" import, src/html.d.ts), so the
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
import { readScopeConfig } from "./scopes";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import taskStatusHtml from "../widgets/dist/task-status.html?raw";
import dashboardHtml from "../widgets/dist/dashboard.html?raw";
import planHtml from "../widgets/dist/plan.html?raw";

/** The orders table, shown with list_orders results. */
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";

/** The sales chart, shown with get_sales_summary results (Phase D). */
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";

/** The order form, shown with open_order_form results (Phase E). It saves through create_order. */
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";

/** Step 14: the report status card, shown with get_report_status and generate_sales_report results. */
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";

/**
 * Step 19: the composable dashboard, shown with show_sales_dashboard, compare_periods and
 * get_sales_forecast results. It draws only the approved blocks of src/dashboard-schema.ts.
 */
export const DASHBOARD_URI = "ui://stockroom/dashboard.html";

/** Every widget resource, in a fixed order (test/tenancy/surfaces.test.ts S1 lists exactly these). */
/** Step 20: the plan card, shown with get_my_plan (plan and usage, no checkout). */
export const PLAN_URI = "ui://stockroom/plan.html";

export const WIDGET_URIS = [ORDERS_TABLE_URI, SALES_CHART_URI, ORDER_FORM_URI, TASK_STATUS_URI, DASHBOARD_URI, PLAN_URI] as const;

/** One static page per widget: the same for every company. */
function registerWidget(server: McpServer, name: string, uri: string, description: string, html: string): void {
  // Step 16: reading a widget page needs stockroom:read, like every read.
  registerAppResource(server, name, uri, { description, ...readScopeConfig }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
  }));
}

export function registerWidgetResources(server: McpServer): void {
  registerWidget(
    server,
    "Orders table",
    ORDERS_TABLE_URI,
    "TABLE of the company's orders, page by page: the screen for list_orders results. Use for individual orders and their details. " +
      "Not for totals, trends or an overview (the sales chart or the dashboard).",
    ordersTableHtml,
  );
  registerWidget(
    server,
    "Sales chart",
    SALES_CHART_URI,
    "Bar CHART of the company's sales by month, product or customer: the screen for get_sales_summary results. Use for one " +
      "trend or one top-N ranking. Not for several views at once (the dashboard) or individual orders (the orders table).",
    salesChartHtml,
  );
  registerWidget(
    server,
    "Order form",
    ORDER_FORM_URI,
    "Order FORM: pick a customer and products, review, then create (calls create_order). The screen for open_order_form " +
      "results. Use for placing one order by hand. Not for looking at sales or orders.",
    orderFormHtml,
  );
  registerWidget(
    server,
    "Report status",
    TASK_STATUS_URI,
    "Status CARD of a sales report: progress while it is built, then the totals, months and top products and customers. " +
      "The screen for get_report_status and generate_sales_report results. Use for a long report that runs in the " +
      "background. Not for an instant overview (the dashboard).",
    taskStatusHtml,
  );
  registerWidget(
    server,
    "Sales dashboard",
    DASHBOARD_URI,
    "DASHBOARD of the company's sales built from approved parts: headline cards with the change against the period " +
      "before, charts (marked estimates for a forecast) and small tables. The screen for show_sales_dashboard, " +
      "compare_periods and get_sales_forecast results. Use for an overview of a period, a comparison or a forecast. " +
      "Not for paging through orders (the orders table) or placing an order (the order form).",
    dashboardHtml,
  );
  registerWidget(
    server,
    "Your plan",
    PLAN_URI,
    "CARD of the company's Stockroom plan: plan name, this month's usage in units with a bar, what is left and when " +
      "usage starts again. The screen for get_my_plan results. It has no checkout and takes no payment details: " +
      "upgrading is the upgrade_plan tool, which opens Stripe's own page.",
    planHtml,
  );
}
