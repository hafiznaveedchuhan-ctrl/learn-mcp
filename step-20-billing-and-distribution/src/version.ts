/**
 * Step 18: the release version of this server (semver, CHANGELOG.md). It is the
 * MCP server's own version, and every HTTP response carries it in the
 * `stockroom-version` header, so anyone can see which release is live with a
 * plain request, no sign-in needed (scripts/smoke.ts prints it after a deploy).
 */
export const SERVER_VERSION = "1.20.0";
