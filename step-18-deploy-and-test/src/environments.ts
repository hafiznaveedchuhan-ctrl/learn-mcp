/**
 * Step 18: the deploy environments and every name that comes from them, in ONE
 * place. cloudflare.config.ts reads it to build each mode's Worker, and the
 * queue consumers read it at run time (through the DEPLOY_ENV text binding) to
 * know which queues are theirs. So a name can't drift between the config and
 * the code, and staging can never consume production's messages: each
 * environment has its own Worker, queues, Workflow, D1, KV and Neon branch.
 *
 * Ids are here too (they are not secrets). Secrets live only in Cloudflare
 * (cf workers secrets / --secrets-file) and .dev.vars, never in this file.
 */

export const DEPLOY_ENVS = ["production", "staging"] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/** The public origin of each environment: its custom domain, and the base of the MCP resource (<origin>/mcp). */
export const ORIGINS: Record<DeployEnv, string> = {
  production: "https://mcp.ibrahimtoppicks.com",
  staging: "https://mcp-staging.ibrahimtoppicks.com",
};

/**
 * The ids of each environment's own resources. Ids are not secrets
 * (passwords live inside the Hyperdrive configs, secrets in Cloudflare); every
 * name comes from resourceNames() below.
 * test/config.test.ts checks that no id or name is shared between environments.
 */
export const RESOURCE_IDS: Record<DeployEnv, { d1: string; kv: string; hyperdriveShared: string; hyperdriveEnterprise: string }> = {
  production: {
    d1: "c24717a4-f04a-4a91-a5d7-eb9d4afdce63",
    kv: "6cb9f03b3fb64e32a7f0dff2a3ce32ac",
    hyperdriveShared: "8c3a509f1244444d87dbf8358bc9a177",
    hyperdriveEnterprise: "4d027569bf3d45ef9309e9b6abff0f4f",
  },
  staging: {
    d1: "622ac17b-a05c-42ac-adfd-8741c87a584c",
    kv: "c3c34dc9e59e4624ace360644c90dc43",
    hyperdriveShared: "eaaf6ca8a1d84320b9ad1fb3b538701c",
    hyperdriveEnterprise: "6d1d63f4c98e451799b2fe6dd7ef1150",
  },
};

/** Every resource name of one environment. Production keeps step 17's naming pattern; staging adds "-staging". */
export function resourceNames(env: DeployEnv) {
  const worker = env === "staging" ? "learn-mcp-step-18-staging" : "learn-mcp-step-18";
  return {
    worker,
    host: new URL(ORIGINS[env]).host,
    auth: `${worker}-auth`,
    settings: `${worker}-settings`,
    hyperdriveShared: `${worker}-shared`,
    hyperdriveEnterprise: `${worker}-enterprise`,
    orderImports: `${worker}-order-imports`,
    orderImportsDlq: `${worker}-order-imports-dlq`,
    events: `${worker}-events`,
    eventsDlq: `${worker}-events-dlq`,
    salesReportWorkflow: `${worker}-sales-report`,
    neonBranch: env === "staging" ? "step-18-staging" : "step-18",
  } as const;
}
export type ResourceNames = ReturnType<typeof resourceNames>;

/**
 * Which environment this Worker runs as, from its DEPLOY_ENV text binding.
 * Only "staging" selects staging; anything else (production, and the local
 * "development" and "test" modes, which reuse production's names) is production.
 */
export function deployEnvOf(env: { DEPLOY_ENV?: string }): DeployEnv {
  return env.DEPLOY_ENV === "staging" ? "staging" : "production";
}
