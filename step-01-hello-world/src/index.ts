import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler itself holds no request
// state: on every request it calls createServer() to build a fresh McpServer.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// Export an object with fetch(), not the handler callable itself: Wrangler
// treats a function default export as a WorkerEntrypoint class.
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
