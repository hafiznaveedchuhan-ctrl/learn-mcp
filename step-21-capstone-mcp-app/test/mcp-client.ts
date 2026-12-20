import { exports } from "cloudflare:workers";
import { MCP_URL } from "./oauth";

const PROTOCOL_VERSION = "2026-07-28";

export interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

export interface RpcResult<R> {
  status: number;
  result?: R;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * One stateless MCP request with a bearer token. Returns the HTTP status and the JSON-RPC result or error.
 * Step 14: `clientCapabilities` is what the client declares in THIS request's _meta (for example the
 * Tasks extension and elicitation); empty by default, like a client with no optional features.
 */
export async function mcpRequest<R>(
  token: string,
  method: string,
  params: Record<string, unknown>,
  name?: string,
  clientCapabilities: Record<string, unknown> = {},
): Promise<RpcResult<R>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
    Authorization: `Bearer ${token}`,
  };
  if (name) headers["Mcp-Name"] = name;
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
          "io.modelcontextprotocol/clientInfo": {
            name: "vitest",
            version: "1.0.0",
          },
        },
      },
    }),
  });
  const text = await response.text();
  const json = (response.headers.get("content-type") ?? "").includes(
    "text/event-stream",
  )
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
    : text;
  const body = JSON.parse(json || "{}") as {
    result?: R;
    error?: { code: number; message: string; data?: unknown };
  };
  return { status: response.status, result: body.result, error: body.error };
}

/** tools/call for one tool. */
export const callTool = (
  token: string,
  tool: string,
  args: Record<string, unknown> = {},
) =>
  mcpRequest<ToolResult>(
    token,
    "tools/call",
    { name: tool, arguments: args },
    tool,
  );
