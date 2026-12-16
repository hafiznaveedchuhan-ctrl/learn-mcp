/**
 * Step 08, Phase C: the Workers AI REST client used by the embed script
 * (scripts/workers-ai-rest.ts), with a FAKE fetch: no network, no token.
 *
 *   R1 exactly the documented request, and the token ONLY in the header
 *   R2 failures give clear errors, and no error ever contains the token
 */
import { describe, expect, it } from "vitest";
import { restEmbedder } from "../scripts/workers-ai-rest.ts";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "tok-FAKE-never-real-7f3a";
const vec = () => new Array<number>(1024).fill(0.5);

interface Sent {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: string;
}

/** A fetch that records what it was sent and answers with `reply`. */
function fakeFetch(reply: (sent: Sent) => Response): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const s: Sent = {
      url: String(input),
      method: init?.method,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: String(init?.body),
    };
    sent.push(s);
    return reply(s);
  }) as typeof fetch;
  return { fetch: f, sent };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Workers AI REST client (scripts/workers-ai-rest.ts)", () => {
  it("R1. sends exactly the documented request, with the token only in the Authorization header", async () => {
    const { fetch, sent } = fakeFetch((s) => {
      const texts = (JSON.parse(s.body) as { text: string[] }).text;
      return json(200, { success: true, errors: [], messages: [], result: { shape: [texts.length, 1024], data: texts.map(vec) } });
    });
    const embedder = restEmbedder({ accountId: ACCOUNT, token: TOKEN, fetch });
    const out = await embedder.embed(["Payment is due 15 days after the invoice date.", "Refunds are given as store credit."]);

    expect(embedder.model).toBe("@cf/baai/bge-m3");
    expect(out).toHaveLength(2);
    expect(sent).toHaveLength(1);
    const s = sent[0]!;
    expect(s.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/baai/bge-m3`);
    expect(s.method).toBe("POST");
    expect(s.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(s.body)).toEqual({ text: ["Payment is due 15 days after the invoice date.", "Refunds are given as store credit."] });
    // The token is nowhere but the header.
    expect(s.url).not.toContain(TOKEN);
    expect(s.body).not.toContain(TOKEN);
    expect(Object.entries(s.headers).filter(([k, v]) => k !== "authorization" && v.includes(TOKEN))).toEqual([]);
  });

  it("R2. failures are clear, and no error message contains the token", async () => {
    const messages: string[] = [];
    const failWith = async (reply: () => Response) => {
      const { fetch } = fakeFetch(reply);
      try {
        await restEmbedder({ accountId: ACCOUNT, token: TOKEN, fetch }).embed(["a rule"]);
        messages.push("NO ERROR");
      } catch (error) {
        messages.push((error as Error).message);
      }
    };

    await failWith(() => json(400, { success: false, errors: [{ code: 5006, message: "bad input" }], messages: [], result: null }));
    await failWith(() => json(401, { success: false, errors: [{ code: 10000, message: "Authentication error" }] }));
    await failWith(() => json(200, { success: true, errors: [], result: { data: [new Array<number>(1023).fill(0.5)] } }));

    // A bad account id is refused before any request is made.
    const { fetch, sent } = fakeFetch(() => json(200, {}));
    expect(() => restEmbedder({ accountId: "not-an-account", token: TOKEN, fetch })).toThrow("CLOUDFLARE_ACCOUNT_ID must be");
    expect(sent).toHaveLength(0);

    expect(messages[0]).toMatch(/HTTP 400.*5006 bad input/);
    expect(messages[1]).toMatch(/check WORKERS_AI_API_TOKEN/);
    expect(messages[2]).toMatch(/1023 numbers/);
    for (const m of messages) expect(m).not.toContain(TOKEN);
  });
});
