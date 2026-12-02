/**
 * DELIBERATELY BAD tool design, for comparison only (README prompt 6).
 * Never import or register this: server.ts and index.ts do not use it, so
 * Wrangler never bundles it. See TOOL-DESIGN-COMPARISON.md.
 *
 * What is wrong with it, on purpose:
 * - a vague name ("notes") that says nothing about the action;
 * - no title and no description, so the model must guess what it does;
 * - one free-text "action" field and an untyped "data" field instead of a tight schema;
 * - reads and deletes mixed into one tool;
 * - no annotations, so hosts must assume the worst;
 * - no output schema, and a bare "ok" with no id.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    "notes",
    {
      inputSchema: {
        action: z.string(),
        data: z.unknown(),
      },
    },
    // A stub: it stores nothing, because this tool exists only to be compared.
    async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
  );
}
