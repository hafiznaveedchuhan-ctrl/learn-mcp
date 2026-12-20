import { betterAuth, type BetterAuthOptions } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { workersCimdFetch } from "./cimd-fetch";
import { OIDC_SCOPES, STOCKROOM_SCOPES, grantableScopes } from "./scopes";

/**
 * What the auth setup needs from the Worker's environment. Kept as its own
 * type (not the generated Env) so the Better Auth CLI can build the same
 * config in Node, with an in-memory SQLite database (auth.cli.ts).
 */
export interface AuthEnv {
  /** D1 database for auth data only: users, sessions, OAuth clients, companies, members. */
  AUTH_DB: D1Database;
  /** Signs cookies and the signed OAuth query; encrypts keys. From .dev.vars or a Worker secret (cf workers secrets update). */
  BETTER_AUTH_SECRET: string;
  /** Public origin of this Worker, e.g. https://learn-mcp-step-21.<you>.workers.dev */
  BETTER_AUTH_URL: string;
}

/** Better Auth's routes live under this path, so the issuer is <BETTER_AUTH_URL>/api/auth. */
export const AUTH_BASE_PATH = "/api/auth";

/** The MCP endpoint is the protected resource. Every access token is minted for exactly this URL. */
export function mcpResourceUrl(env: Pick<AuthEnv, "BETTER_AUTH_URL">): string {
  return new URL("/mcp", env.BETTER_AUTH_URL).href;
}

/** Name of the access-token claim that carries the company chosen at connect time. */
export const ORG_CLAIM = "org_id";

/** The IDs of every company the user is a member of, read from D1. */
async function companyIdsOf(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt",
    )
    .bind(userId)
    .all<{ organizationId: string }>();
  return results.map((row) => row.organizationId);
}

function isOneOf(value: unknown, ids: string[]): boolean {
  return typeof value === "string" && ids.includes(value);
}

/**
 * Step 16: the company a consent is for, chosen exactly as consentReferenceId
 * (below) chooses it, so the role we read is the role in THAT company.
 */
async function consentCompanyOf(
  db: D1Database,
  userId: string,
  activeOrganizationId: unknown,
): Promise<string | undefined> {
  const companies = await companyIdsOf(db, userId);
  if (companies.length === 1) return companies[0];
  return isOneOf(activeOrganizationId, companies)
    ? (activeOrganizationId as string)
    : undefined;
}

async function roleIn(
  db: D1Database,
  userId: string,
  organizationId: string,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, organizationId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

/** The scopes the client asked for: the consent body's own list, else the signed authorize query's. */
function requestedScope(body: Record<string, unknown>): string {
  if (typeof body.scope === "string") return body.scope;
  if (typeof body.oauth_query === "string")
    return new URLSearchParams(body.oauth_query).get("scope") ?? "";
  return "";
}

/**
 * Builds the Better Auth instance. `database` defaults to the D1 binding; only
 * the CLI config (auth.cli.ts) passes another SQLite database, to generate the schema.
 */
export function createAuth(
  env: AuthEnv,
  database: BetterAuthOptions["database"] = env.AUTH_DB,
) {
  const auth = betterAuth({
    // Better Auth's built-in Kysely adapter detects a D1 binding and uses its D1 dialect.
    database,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    // Only our own pages may call the auth API with cookies.
    trustedOrigins: [env.BETTER_AUTH_URL],

    // Choice A1: email + password, no extra accounts. No email verification in this step.
    emailAndPassword: { enabled: true },

    // With jwt() + mcp() the docs require this: the session JWT endpoint must
    // not mint tokens that could pass for OAuth access tokens.
    disabledPaths: ["/token"],

    // Rate limiting and logs use the real client IP. Cloudflare sets
    // cf-connecting-ip itself at the edge, so a client cannot spoof it.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // Turned on explicitly. Better Auth's default is "on only when NODE_ENV is
    // production", and Workers have no NODE_ENV, so without this the deployed
    // server had NO limits on sign-in, sign-up or client registration. Counters
    // live in D1 (the rateLimit table, migrations/0002), not in memory: many
    // copies of this Worker run at once, and each has its own memory.
    // Built-in rules: sign-in/sign-up 3 per 10 s per IP; /oauth2/register 5 per
    // minute; /oauth2/token 20 per minute; everything else 100 per 10 s.
    rateLimit: { enabled: true, storage: "database" },

    // Step 16: scopes by role, decided by the SERVER at consent (least privilege).
    // Whatever scopes the client asks for, an accepted consent grants only the
    // OIDC scopes plus what the user's role in the chosen company allows:
    // member -> stockroom:read + write; admin/owner -> + stockroom:admin.
    // We rewrite the consent body's scope (Better Auth merges a before hook's
    // returned context into the request), so neither our page nor a hand-made
    // POST can widen it. A member promoted later gets admin by reconnecting
    // (the 403 scope challenge asks the client to); a demoted admin's old token
    // may still carry admin, which is why the D1 role check stays as guard two.
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/oauth2/consent") return;
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (body.accept !== true) return; // a refusal grants nothing anyway
        const session = await getSessionFromCtx(ctx);
        if (!session) return; // the endpoint's own session check answers 401
        const company = await consentCompanyOf(
          env.AUTH_DB,
          session.user.id,
          session.session.activeOrganizationId,
        );
        const role = company
          ? await roleIn(env.AUTH_DB, session.user.id, company)
          : null;
        const granted = grantableScopes(requestedScope(body), role);
        if (granted.length === 0) {
          throw new APIError("FORBIDDEN", {
            message: "Nothing this account may grant was requested.",
          }); // fail closed
        }
        return { context: { body: { ...body, scope: granted.join(" ") } } };
      }),
    },

    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company and is its admin (creatorRole),
          // so every user belongs to a tenant from the first sign-in.
          after: async (user): Promise<void> => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id}`.toLowerCase(),
                userId: user.id,
              },
            });
          },
        },
      },
      session: {
        create: {
          // Start each session in the user's first company, so a user with one
          // company never sees the company picker (choice D1).
          before: async (session, ctx) => {
            const member = await ctx?.context.adapter.findOne<{
              organizationId: string;
            }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            return {
              data: {
                ...session,
                activeOrganizationId: member?.organizationId ?? null,
              },
            };
          },
        },
      },
    },

    plugins: [
      // Signing keys + JWKS. OAuth access tokens become signed JWTs.
      // No set-auth-jwt header: session JWTs are not handed to browsers.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants), members and roles. Choice B1: the creator is "admin",
      // so the roles in this bootcamp are just "member" and "admin".
      organization({
        creatorRole: "admin",
        // Step 07, Phase E: the server sends no email and sign-up doesn't verify
        // email, so a typed address proves nothing. An invitation is accepted
        // only by a signed-in user whose email matches it AND is verified
        // (TENANCY.md, "invitations need a verified email"). No
        // sendInvitationEmail: invite_member returns a link the admin shares.
        requireEmailVerificationOnInvitation: true,
        organizationHooks: {
          // Step 07: every new company (personal or created later) starts on the
          // shared tier, with a row in D1's tenant table (migrations/0003). If
          // this insert ever failed, the company would have no row and every
          // /mcp call for it is refused (src/tenant.ts): it fails closed, never
          // quietly shared. Only an operator moves a company to "enterprise".
          afterCreateOrganization: async ({ organization }) => {
            await env.AUTH_DB.prepare(
              "INSERT INTO tenant (organizationId) VALUES (?) ON CONFLICT DO NOTHING",
            )
              .bind(organization.id)
              .run();
          },
        },
      }),

      // mcp() IS the OAuth 2.1 authorization server (built on the OAuth provider
      // plugin, so oauthProvider() is NOT added separately). It also serves the
      // RFC 9728 protected-resource metadata for /mcp.
      mcp({
        // Audience: every token is minted for this URL, and /mcp only accepts that audience.
        resource: mcpResourceUrl(env),
        // Our own small pages (src/pages.ts).
        loginPage: "/sign-in",
        consentPage: "/consent",
        // OIDC identity + refresh tokens, and (step 16) the three Stockroom
        // scopes. Each tool needs one (src/scopes.ts); consent grants them by
        // role (hooks.before above). Advertised in scopes_supported.
        scopes: [...OIDC_SCOPES, ...STOCKROOM_SCOPES],

        // After sign-in, before consent: choose the company this connection acts for.
        postLogin: {
          page: "/select-company",
          // Choice D1: show the picker only to users with 2+ companies. Decided
          // from the member table, not the session: on sign-up the session can
          // exist before the personal company does.
          shouldRedirect: async ({ session, isContinuation }) => {
            const companies = await companyIdsOf(env.AUTH_DB, session.userId);
            if (companies.length <= 1) return false; // one company: nothing to choose
            if (!isContinuation) return true; // 2+ companies: always ask
            // Back from the picker. The client sends this request, so check the
            // choice is really one of the user's companies before going on.
            return !isOneOf(session.activeOrganizationId, companies);
          },
          // The company this connection acts for. Consent is stored per company,
          // and this value reaches the access token below as org_id.
          consentReferenceId: async ({ session }) => {
            const companies = await companyIdsOf(env.AUTH_DB, session.userId);
            if (companies.length === 1) return companies[0];
            if (isOneOf(session.activeOrganizationId, companies))
              return session.activeOrganizationId as string;
            throw new Error("No company selected for this connection"); // fail closed
          },
        },
        // Put the chosen company into the signed access token. /mcp reads it from
        // the verified token only, and re-checks membership in D1 on every request.
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { [ORG_CLAIM]: referenceId } : {},

        // Choice C1: Dynamic Client Registration stays on only as the fallback the
        // spec still allows; CIMD (below) is preferred. MCP clients register
        // without an account, so unauthenticated registration must be allowed.
        // PKCE stays required and redirect URIs are validated (both defaults).
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }),

      // Client ID Metadata Documents: a client_id that is an HTTPS URL is fetched
      // and validated instead of registered. Advertises
      // client_id_metadata_document_supported: true in discovery.
      cimd({
        fetchClientMetadataResource: workersCimdFetch,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
