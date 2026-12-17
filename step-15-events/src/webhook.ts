/**
 * Step 15: webhook safety and signing for MCP Events webhook delivery.
 *
 * A webhook URL comes from a client, so it is untrusted: without checks, a
 * subscriber could make OUR server call an internal address (server-side
 * request forgery). We check it ourselves (README prompt 4), rather than rely
 * on the platform to block internal addresses:
 *   - https only, port 443 or none, no user:password@ in the URL;
 *   - not an IP literal or a name in a private, loopback, link-local, CGNAT,
 *     multicast or reserved range, nor localhost / *.local / *.internal / *.localhost;
 *   - the NAME is resolved (DNS over HTTPS) and every address it gives must be
 *     public too, so a public-looking name can't point inside;
 *   - redirects are never followed (fetch with redirect: "manual"), so a public
 *     URL can't bounce us to an internal one.
 * The check runs at subscribe time AND again before every delivery (DNS can change).
 *
 * Signing (Events spec, the Standard Webhooks profile):
 *   webhook-signature: v1,<base64 HMAC-SHA256(secret, `${id}.${timestamp}.${body}`)>
 * The secret is the client's "whsec_<base64>" (24 to 64 bytes once decoded).
 */

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** Hostnames that are always local, whatever DNS says. */
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa|invalid|test|example)$/i;

/** Parses a dotted IPv4 address into 4 numbers, or undefined. */
function ipv4Parts(host: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : undefined;
}

/** True for an IPv4 address that is NOT globally reachable (IANA special-purpose registry). */
export function isNonPublicIpv4(host: string): boolean {
  const p = ipv4Parts(host);
  if (!p) return false;
  const [a, b] = [p[0]!, p[1]!];
  return (
    a === 0 || // "this network"
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local (and cloud metadata 169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0 && (p[2] === 0 || p[2] === 2)) || // IETF protocol assignments, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && p[2] === 100) || // TEST-NET-2
    (a === 203 && b === 0 && p[2] === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

/** True for an IPv6 address that is NOT globally reachable. Brackets already removed. */
export function isNonPublicIpv6(host: string): boolean {
  if (!host.includes(":")) return false;
  const h = host.toLowerCase();
  if (h === "::" || h === "::1") return true; // unspecified, loopback
  // IPv4-mapped (::ffff:10.0.0.1) and the URL parser's hex form (::ffff:a00:1): treat all mapped addresses as local.
  if (h.startsWith("::ffff:") || h.startsWith("0:0:0:0:0:ffff:")) return true;
  if (h.startsWith("64:ff9b:")) return true; // NAT64: can reach IPv4 private space
  const first = parseInt(h.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    first === 0x2001 && h.startsWith("2001:db8:") || // documentation
    first === 0 // other ::/16 forms
  );
}

/**
 * The checks that need no network: scheme, port, credentials, and the host
 * when it is a literal address or a local name. Exported for the unit tests.
 */
export function checkWebhookUrlShape(raw: string): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "the webhook URL is not a valid URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "the webhook URL must use https" };
  if (url.username || url.password) return { ok: false, reason: "the webhook URL must not contain a user name or password" };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: "the webhook URL must use the standard https port" };
  if (raw.length > 2048) return { ok: false, reason: "the webhook URL is too long" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isNonPublicIpv4(host) || isNonPublicIpv6(host)) {
    return { ok: false, reason: "the webhook URL points at a private or local address" };
  }
  if (!host.includes(".") && !host.includes(":")) return { ok: false, reason: "the webhook URL must use a full public host name" };
  if (LOCAL_NAMES.test(host)) return { ok: false, reason: "the webhook URL points at a local or reserved name" };
  // Numeric forms the URL parser didn't normalise (decimal or hex host) are refused outright.
  if (/^[0-9.]+$/.test(host) && !ipv4Parts(host)) return { ok: false, reason: "the webhook URL host is not a valid address" };
  return { ok: true, url };
}

/** Resolves a name to its IP addresses. Injected so the tests never touch DNS. */
export type Resolver = (host: string) => Promise<string[]>;

/** DNS over HTTPS (Cloudflare's public resolver), A and AAAA records. */
export const dohResolver: Resolver = async (host) => {
  const addresses: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`DNS lookup failed (${res.status})`);
    const json = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
    for (const answer of json.Answer ?? []) if (answer.type === 1 || answer.type === 28) addresses.push(answer.data);
  }
  return addresses;
};

/**
 * The full check: the shape, then every address the name resolves to.
 * A literal IP (already checked) needs no lookup. A name with no address, or
 * a failed lookup, is refused (fail closed).
 */
export async function checkWebhookUrl(raw: string, resolve: Resolver = dohResolver): Promise<UrlCheck> {
  const shape = checkWebhookUrlShape(raw);
  if (!shape.ok) return shape;
  const host = shape.url.hostname.replace(/^\[|\]$/g, "");
  if (ipv4Parts(host) || host.includes(":")) return shape;
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: false, reason: "the webhook host name could not be looked up" };
  }
  if (addresses.length === 0) return { ok: false, reason: "the webhook host name has no address" };
  if (addresses.some((a) => isNonPublicIpv4(a) || isNonPublicIpv6(a))) {
    return { ok: false, reason: "the webhook host name points at a private or local address" };
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Secrets and signatures
// ---------------------------------------------------------------------------

function base64ToBytes(b64: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return undefined;
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** The key bytes of a valid "whsec_<base64>" secret (24 to 64 bytes), or undefined. */
export function webhookSecretKey(secret: string): Uint8Array | undefined {
  if (!secret.startsWith("whsec_")) return undefined;
  const bytes = base64ToBytes(secret.slice("whsec_".length));
  return bytes && bytes.length >= 24 && bytes.length <= 64 ? bytes : undefined;
}

/** "v1,<base64 HMAC-SHA256>" over `${messageId}.${timestamp}.${body}`. */
export async function signWebhook(secret: string, messageId: string, timestamp: number, body: string): Promise<string> {
  const keyBytes = webhookSecretKey(secret);
  if (!keyBytes) throw new Error("invalid webhook secret");
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${messageId}.${timestamp}.${body}`));
  return `v1,${bytesToBase64(new Uint8Array(mac))}`;
}

/**
 * The headers of one webhook POST. A NEW message id per message (never derived
 * from the event id, as the spec asks); a retry of the same message reuses it.
 */
export async function webhookHeaders(
  secret: string,
  subscriptionId: string,
  messageId: string,
  body: string,
  now: number = Date.now(),
): Promise<Record<string, string>> {
  const timestamp = Math.floor(now / 1000);
  return {
    "content-type": "application/json",
    "webhook-id": messageId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": await signWebhook(secret, messageId, timestamp, body),
    "x-mcp-subscription-id": subscriptionId,
  };
}

/** What happened to one POST. */
export type SendOutcome = "accepted" | "rejected" | "retry";

/**
 * Classifies a webhook response (Events spec): any 2xx = accepted; 410 or 413 =
 * this event is refused for good (no retry); a redirect is never followed and
 * counts as refused (retrying the same URL can't help); anything else = retry.
 */
export function classifyResponse(status: number): SendOutcome {
  if (status >= 200 && status < 300) return "accepted";
  if (status === 410 || status === 413 || (status >= 300 && status < 400)) return "rejected";
  return "retry";
}

/** The network call, injectable for tests. Never follows redirects; 5 s timeout. */
export type Sender = (url: string, init: { headers: Record<string, string>; body: string }) => Promise<{ status: number; text(): Promise<string> }>;

export const fetchSender: Sender = (url, init) =>
  fetch(url, { method: "POST", headers: init.headers, body: init.body, redirect: "manual", signal: AbortSignal.timeout(5000) });
