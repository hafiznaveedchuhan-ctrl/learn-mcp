import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Builds a fresh MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing here is
 * shared between requests or users. Anything that must last between calls
 * belongs in a store (KV, D1, Neon, a Durable Object), never in memory.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });
  registerGreet(server);
  registerGetTime(server);
  return server;
}

function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      // Descriptions are prompts for the model: say what it does and when to use it.
      description:
        "Greet a person by name with a friendly welcome message from Stockroom. " +
        "Use this when the user asks you to say hello to, greet or welcome someone.",
      inputSchema: {
        name: z
          .string()
          .trim()
          .min(1, "name must not be empty")
          .max(100, "name must be at most 100 characters")
          .describe("The name of the person to greet, for example 'Ayesha'."),
      },
      outputSchema: {
        name: z.string(),
        greeting: z.string(),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { name, greeting },
      };
    },
  );
}

function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, optionally in a specific IANA timezone " +
        "(for example 'Asia/Karachi' or 'America/New_York'). Use this when the " +
        "user asks what time or date it is somewhere. Defaults to UTC.",
      inputSchema: {
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("An IANA timezone name such as 'Europe/London'. Omit for UTC."),
      },
      outputSchema: {
        timezone: z.string(),
        iso: z.string(),
        formatted: z.string(),
      },
      // Read-only, but not idempotent: the answer changes every second.
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const timeZone = timezone ?? "UTC";
      let formatter: Intl.DateTimeFormat;
      try {
        // Intl throws a RangeError for an unknown timezone, which we turn into
        // a recoverable tool error the model can fix on its next call.
        formatter = new Intl.DateTimeFormat("en-US", {
          timeZone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone '${timeZone}'. Use an IANA name like 'Europe/London' or 'Asia/Karachi'.`,
            },
          ],
        };
      }

      const now = new Date();
      const formatted = formatter.format(now);
      return {
        content: [{ type: "text", text: `The current time in ${timeZone} is ${formatted}.` }],
        structuredContent: { timezone: timeZone, iso: now.toISOString(), formatted },
      };
    },
  );
}
