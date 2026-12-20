import { createServer } from "node:http";
import { once } from "node:events";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { BASE, MCP_URL, pkce, decodeJwt } from "./staging-client.ts";
import { inputs } from "../src/rules.ts";

const version = "2026-07-28",
  scope = "stockroom:read";
const stock = "get_stock_levels",
  dashboard = "get_inventory_dashboard";
const screens = ["stock", "dashboard", "order", "reorder"].map(
  (s) => "ui://inventory/" + s + ".html",
);
const expected = process.env.EXPECTED_STAGING_ORG;
const fixture = process.argv[2];
let stage = "startup";
function check(ok, label) {
  if (!ok) throw new Error(label);
}
async function post(path, body) {
  stage = path;
  const form = body instanceof URLSearchParams;
  const response = await fetch(BASE + "/api/auth/oauth2/" + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      "content-type": form
        ? "application/x-www-form-urlencoded"
        : "application/json",
    },
    body: form ? body : JSON.stringify(body),
  });
  check(response.ok, "OAuth HTTP " + response.status);
  return response.json();
}
async function login() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const callback = origin + "/callback";
  let timer;
  try {
    const { client_id } = await post("register", {
      client_name: "Step 21 read-only diagnostic",
      application_type: "native",
      redirect_uris: [callback],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      scope,
    });
    check(client_id, "OAuth registration failed");
    const state = crypto.randomUUID();
    const { challenge, verifier } = await pkce();
    const auth = new URL(BASE + "/api/auth/oauth2/authorize");
    auth.search = new URLSearchParams({
      response_type: "code",
      // A shared browser may still have the previous test company's session.
      prompt: "login",
      client_id,
      redirect_uri: callback,
      scope,
      state,
      resource: MCP_URL,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    stage = "browser consent";
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("OAuth timeout")), 600000);
      server.on("request", (req, res) => {
        res.setHeader("cache-control", "no-store");
        res.setHeader("referrer-policy", "no-referrer");
        res.setHeader("content-type", "text/plain");
        if (
          req.method !== "GET" ||
          req.headers.host !== origin.slice(7) ||
          !req.url?.startsWith("/")
        )
          return res.writeHead(400).end();
        let url;
        try {
          url = new URL(req.url, origin);
        } catch {
          return res.writeHead(400).end();
        }
        if (url.origin !== origin) return res.writeHead(400).end();
        if (url.pathname === "/done")
          return res.end("Sign-in returned. Close this tab.");
        if (url.pathname === "/")
          return res.writeHead(302, { location: auth.href }).end();
        if (
          url.pathname !== "/callback" ||
          url.searchParams.get("state") !== state
        )
          return res.writeHead(400).end();
        const value = url.searchParams.get("code");
        if (!value) {
          res.writeHead(403).end("Sign-in declined.");
          reject(new Error("OAuth declined"));
          return;
        }
        res.writeHead(303, { location: "/done" }).end();
        resolve(value);
      });
      console.log(
        fixture,
        "Open locally in a private window and sign in to staging:",
        origin,
      );
    });
    const { access_token } = await post(
      "token",
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callback,
        client_id,
        code_verifier: verifier,
        resource: MCP_URL,
      }),
    );
    stage = "tenant and scope check";
    // Fail closed on a mistaken sign-in. The Worker independently authenticates the JWT.
    const claims = decodeJwt(access_token);
    check(claims.org_id === expected, "Wrong staging organization");
    check(
      [claims.aud].flat().includes(MCP_URL) && claims.scope === scope,
      "Unexpected audience or scope",
    );
    return access_token;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
async function diagnose() {
  check(
    MCP_URL ===
      "https://learn-mcp-step-21-staging.hafiznaveedchuhan.workers.dev/mcp" &&
      expected &&
      ["karachi", "lahore"].includes(fixture),
    "Set EXPECTED_STAGING_ORG and specify karachi or lahore",
  );
  const token = await login();
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: async (url, init) => {
      const req = new Request(url, init);
      check(
        req.url === MCP_URL && req.method === "POST",
        "Unexpected transport target",
      );
      const { method, params } = await req.clone().json();
      check(
        ["server/discover", "tools/list", "resources/list"].includes(method) ||
          (method === "resources/read" && screens.includes(params.uri)) ||
          (method === "tools/call" && [stock, dashboard].includes(params.name)),
        "Unexpected MCP method",
      );
      req.headers.set("authorization", "Bearer " + token);
      const response = await fetch(req, { redirect: "error" });
      console.log(method, response.status, response.headers.get("cf-ray"));
      return response;
    },
  });
  const client = new Client(
    { name: "stockroom-readonly", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: version } } },
  );
  try {
    stage = "server/discover";
    await client.connect(transport);
    check(
      client.getNegotiatedProtocolVersion() === version &&
        client.getServerCapabilities()?.tools,
      "Protocol mismatch",
    );
    stage = "tools/list";
    const { tools } = await client.listTools();
    check(
      tools.length === 23 &&
        Object.keys(inputs).every((name) =>
          tools.some(
            (t) =>
              t.name === name &&
              t.description &&
              t.inputSchema.type === "object" &&
              t.outputSchema?.type === "object",
          ),
        ),
      "Tool catalog mismatch",
    );
    for (const [i, name] of [stock, dashboard].entries()) {
      const t = tools.find((t) => t.name === name),
        a = t.annotations;
      check(
        a?.readOnlyHint === true &&
          a.destructiveHint === false &&
          a.openWorldHint === false &&
          a.idempotentHint === true &&
          t._meta?.ui?.resourceUri === screens[i],
        "Tool metadata mismatch",
      );
    }
    console.log("23 tool definitions validated");
    for (const [i, name] of [stock, dashboard].entries()) {
      stage = name;
      const result = await client.callTool({
        name,
        arguments: i ? {} : { sku: "A100" },
      });
      const data = result.structuredContent;
      check(
        !result.isError && data?.tool === name && data.rows?.length === 1,
        "Tool returned no valid result",
      );
      const row = data.rows[0];
      const plain = result.content.find((c) => c.type === "text")?.text;
      check(
        plain?.includes(JSON.stringify(data.rows)),
        "Text fallback mismatch",
      );
      if (!i) {
        const count = fixture === "karachi" ? 4 : 77;
        check(
          row.sku === "A100" &&
            row.on_hand === count &&
            row.incoming === 18 &&
            row.position === count + 18,
          "Stock mismatch",
        );
        console.log(fixture, "A100", row.on_hand, row.incoming, row.position);
      } else {
        check(
          row.low_stock === 1 &&
            row.open_orders === 2 &&
            row.deliveries === 1 &&
            Number(row.approved_paisa) === 444420,
          "Dashboard mismatch",
        );
        console.log(fixture, "Dashboard and text verified");
      }
    }
    stage = "resources/list";
    const { resources } = await client.listResources();
    for (const uri of screens) {
      stage = "resources/read " + uri;
      const mime = "text/html;profile=mcp-app";
      check(
        resources.some((r) => r.uri === uri && r.mimeType === mime),
        "Resource missing",
      );
      const { contents } = await client.readResource({ uri });
      check(
        contents[0]?.uri === uri &&
          contents[0].mimeType === mime &&
          contents[0].text?.includes("<html"),
        "Widget mismatch",
      );
    }
    console.log(
      "Four MCP Apps resources verified. Host rendering still requires observation.",
    );
  } finally {
    await client.close();
  }
}
diagnose().catch((e) => {
  const safe =
    /^(OAuth HTTP \d+|OAuth timeout|OAuth declined|Wrong staging organization|Unexpected audience or scope|Set EXPECTED_STAGING_ORG and specify karachi or lahore|Protocol mismatch|Tool catalog mismatch|Tool metadata mismatch|Tool returned no valid result|Text fallback mismatch|Stock mismatch|Dashboard mismatch|Resource missing|Widget mismatch)$/;
  console.error(
    "Diagnostic stopped at",
    stage,
    safe.test(e.message) ? e.message : "Request failed",
  );
  process.exitCode = 1;
});
