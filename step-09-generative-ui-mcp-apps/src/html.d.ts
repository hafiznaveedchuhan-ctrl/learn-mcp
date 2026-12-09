/**
 * Step 09, Phase B: Wrangler (and the Vitest Workers pool) bundle any imported
 * .html file as a STRING, by their default "Text" module rule for **\/*.html.
 * The Worker uses this to serve the built widgets (widgets/dist/<name>.html)
 * as ui:// resources without a filesystem at run time.
 */
declare module "*.html" {
  const html: string;
  export default html;
}
