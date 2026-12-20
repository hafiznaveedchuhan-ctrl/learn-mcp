import { createAuth, type Auth, type AuthEnv } from "./auth";

/**
 * The one Better Auth instance per isolate (step 07, Phase E: moved here from
 * src/index.ts so tools can use the same instance, for example invite_member
 * writing through its database adapter).
 *
 * It holds configuration plus bindings, not user data, so one per isolate is
 * safe: every request still reads D1.
 */
let auth: Auth | undefined;

export function getAuth(env: Env): Auth {
  if (!auth) auth = createAuth(readAuthEnv(env));
  return auth;
}

// BETTER_AUTH_SECRET is a secret (.dev.vars locally, `npx cf workers secrets update` when
// deployed), so it is not in the generated Env type. Fail with a clear message
// instead of signing anything with an empty secret.
function readAuthEnv(env: Env): AuthEnv {
  const secret = (env as Env & { BETTER_AUTH_SECRET?: string })
    .BETTER_AUTH_SECRET;
  if (!secret)
    throw new Error(
      "BETTER_AUTH_SECRET is not set. Add it to .dev.vars locally, or with `npx cf workers secrets update BETTER_AUTH_SECRET` when deployed.",
    );
  return {
    AUTH_DB: env.AUTH_DB,
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
  };
}
