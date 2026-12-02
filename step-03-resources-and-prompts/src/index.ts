import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Called by create_note and delete_note. It publishes
// notifications/resources/list_changed on the handler's notify controls.
// The handler's event bus lives in this isolate's memory, so only a client
// with an open subscriptions/listen stream on THIS handler can receive it;
// other copies of the Worker never see it. Workers also forbid one request
// from writing to a stream another request opened, so in production the
// notice mostly does not arrive. That is fine for this step: a client that
// misses it simply re-reads resources/list. Reliable fan-out needs shared
// state such as a Durable Object (step 11).
function notesChanged(): void {
  handler.notify.resourcesChanged();
}

// Created once, when the Worker starts. The handler itself holds no request
// state: on every request it calls the factory to build a fresh McpServer.
const handler = createMcpHandler(() => createServer({ notesChanged }), { route: "/mcp" });

// Export an object with fetch(), not the handler callable itself: Wrangler
// treats a function default export as a WorkerEntrypoint class.
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
