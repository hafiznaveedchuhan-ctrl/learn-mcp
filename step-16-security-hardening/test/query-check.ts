/**
 * The QUERY CHECK (step 06 Phase D): reads each business SQL statement and
 * flags any table that is not tied to the caller's company ($1).
 *
 * Why it exists: row-level security hides a missing `WHERE org_id = $1`. The
 * query still returns only the caller's rows, so the data matrix passes, and
 * the bug sits there until a policy is changed or dropped (planted bug 3).
 * This check looks at the SQL itself, so it catches what the matrix can't.
 *
 * The rule, for every reference to a business table (FROM, JOIN or UPDATE,
 * and INSERT INTO targets):
 *   - an aliased table is tied when `<alias>.org_id = $1` appears, or
 *     `<alias>.org_id = <other>.org_id` where <other> is tied (followed
 *     through any number of joins);
 *   - a table with no alias is tied when an unqualified `org_id = $1` appears;
 *   - INSERT INTO <table> (org_id, ...) SELECT $1, ... : the new rows' org_id IS $1.
 * $1 means exactly $1: by the rule in src/queries.ts it is always the company.
 *
 * It is a static check of fixed SQL text written in this project's style, not
 * a full SQL parser: it may refuse an unusual but correct query (then rewrite
 * the query in the house style), and its tests show it refuses the bad shapes.
 */

/** Words that can follow a table name but are not an alias. */
const NOT_AN_ALIAS = new Set([
  "on", "where", "join", "left", "right", "inner", "full", "cross", "natural", "group", "order", "limit",
  "offset", "having", "union", "using", "set", "returning", "with", "select", "and", "or", "window", "for",
]);

/** Returns one message per business-table reference that isn't tied to $1. Empty = the statement passes. */
export function unscopedReferences(sql: string, businessTables: ReadonlySet<string>): string[] {
  const text = sql.replace(/\s+/g, " ");
  const problems: string[] = [];

  // 1. Every reference to a business table, with its alias (if any).
  const refs: Array<{ table: string; alias?: string }> = [];
  for (const m of text.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+((?:public|staging)\.[a-z_0-9]+)(?:\s+(?:AS\s+)?([a-z_][a-z_0-9]*))?/gi)) {
    const table = m[1]!.toLowerCase();
    if (!businessTables.has(table)) continue;
    const word = m[2]?.toLowerCase();
    refs.push({ table, alias: word && !NOT_AN_ALIAS.has(word) ? word : undefined });
  }

  // 2. INSERT targets: org_id must be the first column and $1 the first value.
  for (const m of text.matchAll(/\bINSERT INTO\s+((?:public|staging)\.[a-z_0-9]+)/gi)) {
    const table = m[1]!.toLowerCase();
    if (!businessTables.has(table)) continue;
    const rest = text.slice(m.index! + m[0].length);
    if (!/^\s*\(\s*org_id\s*,[^)]*\)\s*SELECT\s+\$1(?!\d)\s*,/i.test(rest)) {
      problems.push(`INSERT INTO ${table} must be "(org_id, ...) SELECT $1, ...": the new rows' company must be $1`);
    }
  }

  // 3. Which aliases are tied to $1 (directly, or through org_id joins).
  const tied = new Set<string>();
  for (const m of text.matchAll(/\b([a-z_][a-z_0-9]*)\.org_id\s*=\s*\$1(?!\d)/gi)) tied.add(m[1]!.toLowerCase());
  for (const m of text.matchAll(/\$1(?!\d)\s*=\s*([a-z_][a-z_0-9]*)\.org_id\b/gi)) tied.add(m[1]!.toLowerCase());
  const joins = [...text.matchAll(/\b([a-z_][a-z_0-9]*)\.org_id\s*=\s*([a-z_][a-z_0-9]*)\.org_id\b/gi)].map((m) => [
    m[1]!.toLowerCase(),
    m[2]!.toLowerCase(),
  ]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [a, b] of joins) {
      if (tied.has(a!) !== tied.has(b!)) {
        tied.add(a!);
        tied.add(b!);
        changed = true;
      }
    }
  }
  // An unqualified "org_id = $1" (not "x.org_id") ties the tables that have no alias.
  const unqualifiedTied = /(?<![.\w])org_id\s*=\s*\$1(?!\d)/i.test(text);

  for (const ref of refs) {
    const ok = ref.alias ? tied.has(ref.alias) : unqualifiedTied;
    if (!ok) {
      problems.push(
        ref.alias
          ? `${ref.table} (alias ${ref.alias}) is not tied to $1: add ${ref.alias}.org_id = $1, or join it on org_id to a table that is`
          : `${ref.table} has no org_id = $1 filter`,
      );
    }
  }
  return problems;
}

/** Runs the check on a whole registry, like src/queries.ts QUERIES. Returns { name: problems } for the failures only. */
export function checkQueries(
  queries: Readonly<Record<string, string>>,
  businessTables: ReadonlySet<string>,
): Record<string, string[]> {
  const failures: Record<string, string[]> = {};
  for (const [name, sql] of Object.entries(queries)) {
    const problems = unscopedReferences(sql, businessTables);
    if (problems.length > 0) failures[name] = problems;
  }
  return failures;
}
