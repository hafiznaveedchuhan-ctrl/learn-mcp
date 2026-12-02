import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: ToolResult;
  error?: { code: number; message: string };
}

/**
 * Sends one stateless MCP tools/call request to the Worker.
 *
 * The 2026-07-28 spec has no handshake and no session: every request carries
 * the protocol version and the client's capabilities itself, in the
 * MCP-Protocol-Version / Mcp-Method / Mcp-Name headers and the _meta envelope.
 */
async function callTool(id: number, tool: string, args: Record<string, unknown>): Promise<JsonRpcResponse> {
  const response = await exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": tool,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: tool,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  return parseBody(response);
}

// The server may answer with plain JSON or with a short SSE stream; accept both.
async function parseBody(response: Response): Promise<JsonRpcResponse> {
  const text = await response.text();
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) throw new Error(`No data line in SSE response: ${text}`);
    return JSON.parse(dataLine.slice("data:".length)) as JsonRpcResponse;
  }
  return JSON.parse(text) as JsonRpcResponse;
}

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `user-${i}`);

    // All 20 requests are in flight at the same time. If any state were shared
    // between requests, names would get crossed or calls would fail.
    const responses = await Promise.all(names.map((name, i) => callTool(i + 1, "greet", { name })));

    responses.forEach((res, i) => {
      const name = names[i]!;
      expect(res.error).toBeUndefined();
      expect(res.id).toBe(i + 1);
      expect(res.result?.isError).not.toBe(true);
      expect(res.result?.structuredContent?.name).toBe(name);

      const text = res.result?.content[0]?.text ?? "";
      expect(text).toContain(name);
      // No other caller's name may appear in this response.
      const others = names.filter((n) => n !== name);
      for (const other of others) {
        expect(text).not.toMatch(new RegExp(`\\b${other}\\b`));
      }
    });
  });
});

describe("tools", () => {
  it("get_time returns the time in a valid IANA timezone", async () => {
    const res = await callTool(1, "get_time", { timezone: "Asia/Karachi" });
    expect(res.result?.isError).not.toBe(true);
    expect(res.result?.structuredContent?.timezone).toBe("Asia/Karachi");
    expect(typeof res.result?.structuredContent?.iso).toBe("string");
  });

  it("get_time defaults to UTC", async () => {
    const res = await callTool(1, "get_time", {});
    expect(res.result?.structuredContent?.timezone).toBe("UTC");
  });

  it("get_time returns a recoverable error for an unknown timezone", async () => {
    const res = await callTool(1, "get_time", { timezone: "Mars/Olympus_Mons" });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toContain("Unknown timezone");
  });

  it("greet rejects an empty name", async () => {
    const res = await callTool(1, "greet", { name: "   " });
    // Input validation failures come back as a tool error (or a JSON-RPC error).
    const failed = res.error !== undefined || res.result?.isError === true;
    expect(failed).toBe(true);
  });
});
