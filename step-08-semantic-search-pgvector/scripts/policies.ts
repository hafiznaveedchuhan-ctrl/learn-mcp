/**
 * Step 08, Phase C: reads one policy file into one document and its passages.
 *
 * The format (policies/<company>/<document>.md) is strict, so every rule gets
 * a stable line number the model can cite:
 *   line 1          "# <title>"
 *   every other     "<n>. <rule>", numbered 1, 2, 3 ... with no gaps
 *   blank lines     allowed, ignored
 * Anything else is an error that names the file and the line. One rule per
 * line: the rule number IS the passage's "line" (the citation).
 *
 * Pure: no file system here, so the tests can feed it text directly.
 */

export interface PolicyRule {
  /** The rule number, stored as policy_passages.line and cited by the model. */
  line: number;
  content: string;
}

export interface PolicyDocument {
  /** The file name without ".md": a short slug such as "discounts". */
  documentId: string;
  title: string;
  rules: PolicyRule[];
}

/** The same shape migration 0009 enforces on policy_documents.document_id. */
const DOCUMENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 0009's limits: title 1..200 characters, rule text 1..1000, line 1..500. */
const MAX_TITLE = 200;
const MAX_RULE = 1000;
const MAX_RULES = 500;

export function parsePolicy(fileName: string, text: string): PolicyDocument {
  const fail = (lineNo: number | null, why: string): never => {
    throw new Error(`${fileName}${lineNo === null ? "" : `, line ${lineNo}`}: ${why}`);
  };

  const documentId = fileName.replace(/\.md$/, "");
  if (!fileName.endsWith(".md") || !DOCUMENT_ID.test(documentId)) {
    fail(null, "the file name must be a short lowercase slug ending in .md, such as discounts.md");
  }

  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const firstIndex = lines.findIndex((l) => l.trim() !== "");
  if (firstIndex === -1) fail(null, "the file is empty");

  const titleMatch = /^# (.+)$/.exec(lines[firstIndex]!.trim());
  if (!titleMatch) fail(firstIndex + 1, 'the first line must be the title, written "# <title>"');
  const title = titleMatch![1]!.trim();
  if (title.length > MAX_TITLE) fail(firstIndex + 1, `the title is longer than ${MAX_TITLE} characters`);

  const rules: PolicyRule[] = [];
  for (let i = firstIndex + 1; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (raw === "") continue;
    const m = /^(\d+)\.\s+(.+)$/.exec(raw);
    if (!m) fail(i + 1, 'every rule must be one line written "<n>. <rule>"');
    const n = Number(m![1]);
    const expected = rules.length + 1;
    if (n !== expected) fail(i + 1, `rule ${n} is out of order: expected rule ${expected} (numbered 1, 2, 3 ... with no gaps or repeats)`);
    const content = m![2]!.trim();
    if (content.length > MAX_RULE) fail(i + 1, `rule ${n} is longer than ${MAX_RULE} characters`);
    rules.push({ line: n, content });
  }
  if (rules.length === 0) fail(null, "the file has a title but no numbered rules");
  if (rules.length > MAX_RULES) fail(null, `more than ${MAX_RULES} rules`);

  return { documentId, title, rules };
}
