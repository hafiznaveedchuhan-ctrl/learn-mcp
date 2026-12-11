/**
 * Step 09, Phase B: builds EVERY widget into one self-contained HTML file.
 *
 *   npm run build:widgets        (node widgets/build.ts)
 *
 * Each folder widgets/src/<name>/ that has an index.html is one widget. Vite
 * builds it alone (vite-plugin-singlefile needs one entry per build) into a
 * scratch folder, and the single HTML file is moved to widgets/dist/<name>.html.
 * widgets/dist/ is git-ignored: typecheck, test and deploy all run this first,
 * so a clean clone always builds its widgets before anything uses them.
 *
 * The Worker never reads these files at run time (it has no filesystem):
 * Wrangler bundles `import html from "../widgets/dist/<name>.html"` as a
 * string (its default "Text" module rule for **\/*.html).
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";

const widgetsDir = import.meta.dirname;
const srcDir = join(widgetsDir, "src");
const distDir = join(widgetsDir, "dist");
const scratchDir = join(distDir, ".build");

/** Widget folders: every widgets/src/<name>/ with an index.html (shared/ has none). */
const names = readdirSync(srcDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(srcDir, entry.name, "index.html")))
  .map((entry) => entry.name)
  .sort();

if (names.length === 0) {
  console.error("No widgets found: expected widgets/src/<name>/index.html");
  process.exit(1);
}

mkdirSync(distDir, { recursive: true });

for (const name of names) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    console.error(`Widget folder "${name}" must be lower-case kebab-case (it becomes ui://.../${name}.html).`);
    process.exit(1);
  }
  const outDir = join(scratchDir, name);
  await build({
    configFile: join(widgetsDir, "vite.config.ts"),
    root: join(srcDir, name),
    build: { outDir, emptyOutDir: true },
  });
  const target = join(distDir, `${name}.html`);
  rmSync(target, { force: true });
  renameSync(join(outDir, "index.html"), target);
  console.log(`built widgets/dist/${name}.html  ${statSync(target).size} bytes`);
}

rmSync(scratchDir, { recursive: true, force: true });
