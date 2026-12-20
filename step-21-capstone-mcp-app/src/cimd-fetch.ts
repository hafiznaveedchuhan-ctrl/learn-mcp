/**
 * Workers transport for Better Auth's CIMD plugin (Client ID Metadata Documents).
 *
 * When an MCP client such as ChatGPT connects, its client_id is an HTTPS URL
 * (for example https://chatgpt.com/oauth/client.json). Our auth server fetches
 * that URL to learn the client's name and redirect URIs. Better Auth only ships
 * a Node transport, so on Workers we supply our own, built on fetch().
 *
 * Rules, from the CIMD plugin docs:
 * - Only https: URLs, and only GET or HEAD.
 * - Never follow a redirect: a redirect could send us to a document the
 *   client_id URL does not own. 301, 302, 303, 307 and 308 are refused.
 * - 304 Not Modified is allowed through, because the plugin revalidates a
 *   cached document with If-None-Match and expects a 304 back.
 * - Pass the plugin's headers and abort signal through unchanged (it sets the
 *   timeout and the caching headers).
 *
 * Known limit: the Node transport pins the DNS answer to block private
 * addresses. Workers fetch() cannot do that, but Cloudflare's network does not
 * route Worker subrequests to private networks, which covers most of that risk.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function workersCimdFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") {
    throw new TypeError(
      `Client metadata must be fetched over https, got ${url.protocol}`,
    );
  }

  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    throw new TypeError(
      `Client metadata fetch allows only GET or HEAD, got ${method}`,
    );
  }

  // redirect: "manual" hands the 3xx back to us instead of following it.
  const response = await fetch(url, { ...init, method, redirect: "manual" });

  if (REDIRECT_STATUSES.has(response.status)) {
    throw new TypeError(
      `Client metadata document redirected (HTTP ${response.status}); redirects are refused`,
    );
  }
  return response; // 200, 304 and errors go back to the plugin, which validates them.
}
