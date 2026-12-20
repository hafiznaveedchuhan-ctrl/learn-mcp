// Local fixture host only. It never connects to a user account or remote MCP server.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 440, height: 700 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const html = readFileSync("widgets/dist/inventory.html", "utf8");
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: route.request().url().endsWith("/widget")
        ? html
        : `<iframe src="/widget" width="410" height="650"></iframe><script>
 const send=m=>frames[0].postMessage({jsonrpc:'2.0',...m},'*')
 window.onmessage=e=>{
 const {method,id,params}=e.data
 if(method==='ui/initialize')send({id,result:{protocolVersion:params.protocolVersion,hostInfo:{name:'test',version:'1'},hostCapabilities:{serverTools:{}},hostContext:{theme:'light'}}})
 if(method==='ui/notifications/initialized')window.ready=true
 if(method==='tools/call'){window.called=params.name;send({id,result:{content:[],structuredContent:{tool:'get_purchase_draft',manager:false,screen:'reorder',rows:[{version:0,lines:[]}]}}})}
 }
 </script>`,
    }),
  );
  await page.goto("https://fixture.invalid/");
  await page.waitForFunction(() => window.ready, null, { timeout: 6000 });
  const frame = page.frameLocator("iframe");
  const show = async (tool, screen, rows) =>
    page.evaluate(
      (params) =>
        frames[0].postMessage(
          { jsonrpc: "2.0", method: "ui/notifications/tool-result", params },
          "*",
        ),
      { content: [], structuredContent: { tool, screen, rows, manager: true } },
    );
  await show("get_stock_levels", "stock", [
    { sku: "A100", name: "Black Tea", on_hand: 4 },
  ]);
  await frame.getByText("Black Tea").waitFor({ timeout: 3000 });
  await show("get_reorder_suggestions", "stock", [
    { sku: "A100", supplier: "North Supply", suggested: 18 },
  ]);
  await frame.getByText(/Prepare A100/).click({ timeout: 3000 });
  await frame.getByText("Private purchase draft").waitFor({ timeout: 3000 });
  assert.equal(await frame.getByLabel("Units").inputValue(), "18");
  await show("get_purchase_order", "order", [
    {
      po: "PO-1",
      status: "pending",
      total_paisa: 222210,
      lines: [{ sku: "A100", units: 12 }],
      notes: "<img src=x onerror=alert(1)>",
    },
  ]);
  await frame.getByText(/Review approval/).waitFor({ timeout: 3000 });
  assert.equal(await frame.locator("img").count(), 0);
  assert.match(
    await frame.getByText(/Review approval/).innerText(),
    /PKR\s*2,222\.10/,
  );
  await show("get_inventory_dashboard", "dashboard", [
    { low_stock: 2, approved_paisa: 12345 },
  ]);
  await frame.getByText("Review shortages").waitFor({ timeout: 3000 });
  assert.match(await frame.locator("body").innerText(), /PKR\s*123\.45/);
  assert.deepEqual(errors, []);
  console.log(
    "Local simulated host: four React screens, draft prefill and inert HTML passed.",
  );
} finally {
  await browser.close();
}
