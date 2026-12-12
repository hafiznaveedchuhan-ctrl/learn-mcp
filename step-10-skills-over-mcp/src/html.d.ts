/**
 * Step 09, Phase B, moved to Vite in step 10, Phase B: the Worker serves the
 * built widgets (widgets/dist/<name>.html) as ui:// resources without a
 * filesystem at run time, so each file is imported as a STRING. Under Wrangler
 * that was its default "Text" module rule for **\/*.html; under Vite (cf build,
 * and the Vitest plugin) it is Vite's standard "?raw" import suffix.
 */
declare module "*.html?raw" {
  const html: string;
  export default html;
}

/** Step 10, Phase C: skill files (skills/<name>/SKILL.md) are bundled the same way. */
declare module "*.md?raw" {
  const markdown: string;
  export default markdown;
}
