/**
 * Step 08, Phase C: the sales policies in policies/ and their parser
 * (scripts/policies.ts). Pure: the files are read as text when the test is
 * built, the same way query-check reads src/.
 *
 *   P1 all six files parse: three documents per company, rules 1..n
 *   P2 Karachi Traders' discount limit is LOWER than Lahore Supplies'
 *   P3 the parser refuses badly written files, naming the file and the line
 */
import { describe, expect, it } from "vitest";
import { parsePolicy, type PolicyDocument } from "../scripts/policies.ts";

const raw = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });

/** Parsed documents per company folder, in file-name order. */
function byCompany(): Record<string, PolicyDocument[]> {
  const out: Record<string, PolicyDocument[]> = {};
  for (const path of Object.keys(raw).sort()) {
    const [, company, file] = /policies\/([^/]+)\/([^/]+)$/.exec(path)!;
    (out[company!] ??= []).push(parsePolicy(file!, raw[path]!));
  }
  return out;
}

/** "up to N percent" in a document's rule 1. */
function limitOf(doc: PolicyDocument): number {
  const m = /up to (\d+) percent/.exec(doc.rules[0]!.content);
  if (!m) throw new Error(`${doc.documentId} rule 1 does not say "up to N percent"`);
  return Number(m[1]);
}

describe("the sales policies", () => {
  it("P1. all six files parse: three documents per company, rules numbered 1..n, each 1..1000 characters", () => {
    const companies = byCompany();
    expect(Object.keys(companies).sort()).toEqual(["karachi-traders", "lahore-supplies"]);
    for (const [company, docs] of Object.entries(companies)) {
      expect(docs.map((d) => d.documentId), company).toEqual(["credit-terms", "discounts", "returns"]);
      for (const doc of docs) {
        expect(doc.title.length, `${company}/${doc.documentId}`).toBeGreaterThan(0);
        expect(doc.rules.map((r) => r.line), `${company}/${doc.documentId}`).toEqual(doc.rules.map((_, i) => i + 1));
        for (const r of doc.rules) expect(r.content.length, `${company}/${doc.documentId} ${r.line}`).toBeGreaterThan(0);
        for (const r of doc.rules) expect(r.content.length, `${company}/${doc.documentId} ${r.line}`).toBeLessThanOrEqual(1000);
      }
    }
    const count = (docs: PolicyDocument[]) => docs.reduce((n, d) => n + d.rules.length, 0);
    expect(count(companies["karachi-traders"]!)).toBe(15);
    expect(count(companies["lahore-supplies"]!)).toBe(14);
  });

  it("P2. Karachi Traders' discount limit is lower than Lahore Supplies'", () => {
    const companies = byCompany();
    const discounts = (company: string) => companies[company]!.find((d) => d.documentId === "discounts")!;
    const karachi = limitOf(discounts("karachi-traders"));
    const lahore = limitOf(discounts("lahore-supplies"));
    expect({ karachi, lahore }).toEqual({ karachi: 10, lahore: 15 });
    expect(karachi).toBeLessThan(lahore);
  });

  it("P3. the parser refuses badly written files, naming the file (and the line)", () => {
    expect(() => parsePolicy("x.md", "1. A rule with no title")).toThrow(/^x\.md, line 1: the first line must be the title/);
    expect(() => parsePolicy("x.md", "# Title\n1. First\nA line that is not a rule")).toThrow(/^x\.md, line 3: every rule must be one line/);
    expect(() => parsePolicy("x.md", "# Title\n1. First\n3. Third")).toThrow(/^x\.md, line 3: rule 3 is out of order: expected rule 2/);
    expect(() => parsePolicy("x.md", "# Title\n1. First\n1. Again")).toThrow(/^x\.md, line 3: rule 1 is out of order: expected rule 2/);
    expect(() => parsePolicy("x.md", "  \n")).toThrow(/^x\.md: the file is empty/);
    // And the file name itself must be a slug (it becomes document_id).
    expect(() => parsePolicy("Bad Name.md", "# T\n1. R")).toThrow(/^Bad Name\.md: the file name must be/);
  });
});
