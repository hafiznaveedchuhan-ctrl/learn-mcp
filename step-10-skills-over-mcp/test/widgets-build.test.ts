/**
 * Step 09, Phase B: the widget build pipeline (phase-B-plan.txt, B6).
 *
 * `npm test` runs `npm run build:widgets` first, so widgets/dist/ is fresh.
 * Files are read the same way as the other source-scanning tests
 * (import.meta.glob with ?raw, rewritten by Vite before the test runs in
 * workerd). B-T4 instead imports the HTML the way the WORKER will: a plain
 * import, turned into a string by the default "Text" module rule for *.html.
 */
import { describe, expect, it } from "vitest";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";

/** Every widget folder (widgets/src/<name>/index.html), keyed by name. */
const sourceEntries = import.meta.glob<string>("../widgets/src/*/index.html", { query: "?raw", import: "default", eager: true });
/** Every built widget (widgets/dist/<name>.html), keyed by name. */
const builtFiles = import.meta.glob<string>("../widgets/dist/*.html", { query: "?raw", import: "default", eager: true });

const widgetNames = Object.keys(sourceEntries)
  .map((path) => /\/widgets\/src\/([^/]+)\/index\.html$/.exec(path)?.[1])
  .filter((name): name is string => name !== undefined)
  .sort();

function builtHtml(name: string): string | undefined {
  const entry = Object.entries(builtFiles).find(([path]) => path.endsWith(`/widgets/dist/${name}.html`));
  return entry?.[1];
}

/** 600 KB per widget file (phase-B-plan.txt B6). Re-set from the measured size later. */
const MAX_WIDGET_BYTES = 600 * 1024;

describe("widget build (Phase B)", () => {
  it("B-T1. every widgets/src/<name>/ has a built, non-empty widgets/dist/<name>.html", () => {
    expect(widgetNames.length).toBeGreaterThan(0);
    for (const name of widgetNames) {
      const html = builtHtml(name);
      expect(html, `widgets/dist/${name}.html is missing: run npm run build:widgets`).toBeDefined();
      expect(html!.length).toBeGreaterThan(0);
      expect(html!).toMatch(/<html/i);
    }
  });

  it("B-T2. no external loads: every script is inline, no <link href>, no http(s):// or // src/href", () => {
    for (const name of widgetNames) {
      const html = builtHtml(name)!;
      // A <script> with a src attribute loads code from somewhere else.
      expect(html, `${name}: <script src=...>`).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
      // A <link href=...> loads a stylesheet (or anything else) from a URL.
      expect(html, `${name}: <link href=...>`).not.toMatch(/<link\b[^>]*\bhref\s*=/i);
      // No src= or href= anywhere that points off the page.
      expect(html, `${name}: external src/href`).not.toMatch(/\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
      // And the code really is inline.
      expect(html).toMatch(/<script\b[^>]*>[\s\S]{100,}<\/script>/i);
    }
  });

  it("B-T3. each built widget stays under the size cap", () => {
    for (const name of widgetNames) {
      const bytes = new TextEncoder().encode(builtHtml(name)!).length;
      console.log(`[report] widgets/dist/${name}.html: ${bytes} bytes (cap ${MAX_WIDGET_BYTES})`);
      expect(bytes).toBeLessThanOrEqual(MAX_WIDGET_BYTES);
    }
  });

  it("B-T4. the Worker's own import gives the built HTML as a string (Text module rule in workerd)", () => {
    // Phase C: the placeholder is gone; the first real widget proves the same rule.
    expect(typeof ordersTableHtml).toBe("string");
    expect(ordersTableHtml).toContain("Orders");
    expect(ordersTableHtml).toBe(builtHtml("orders-table"));
  });
});
