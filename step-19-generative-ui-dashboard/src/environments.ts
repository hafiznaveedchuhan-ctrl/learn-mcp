/**
 * The deploy environment and every name that comes from it, in ONE place.
 * cloudflare.config.ts reads it to build the Worker, and the queue consumers
 * read it at run time (through the DEPLOY_ENV text binding) to know which
 * queues are theirs. So a name can't drift between the config and the code.
 *
 * Step 18 had two environments (staging and production) on custom domains.
 * Step 19 deploys ONE Worker, learn-mcp-step-19, on its workers.dev address:
 * this step adds the dashboard, not a second pipeline, and step 18's domains
 * stay with step 18 (still live while it is graded). The shape (a list of
 * environments, resourceNames(), deployEnvOf()) is kept so the consumers and
 * the config read names exactly as before.
 *
 * Ids are here too (they are not secrets). Secrets live only in Cloudflare
 * (cf workers secrets / --secrets-file) and .dev.vars, never in this file.
 */

export const DEPLOY_ENVS = ["production"] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/** The public origin: the base of Better Auth and of the MCP resource (<origin>/mcp). */
export const ORIGINS: Record<DeployEnv, string> = {
  production: "https://learn-mcp-step-19.hafiznaveedchuhan.workers.dev",
};

/**
 * The ids of step 19's own resources (created 2026-12-18). None is shared with
 * an earlier step: test/config.test.ts checks that no step 18 id is reused.
 */
export const RESOURCE_IDS: Record<DeployEnv, { d1: string; kv: string; hyperdriveShared: string; hyperdriveEnterprise: string }> = {
  production: {
    d1: "43d5ce1e-fe1a-4ac2-8b1f-e4dcf94901af",
    kv: "2ca085003f1c451d9cf6dc663f6766f8",
    // Created by scripts/create-hyperdrive.ts in the learner's own terminal (caching disabled on both).
    hyperdriveShared: "e7c35331eef4430f9f88352b6ac3d406",
    hyperdriveEnterprise: "ca8746edd91b48dd87c81d2322665a15",
  },
};

/** Every resource name of the environment, all starting with the Worker's name. */
export function resourceNames(_env: DeployEnv) {
  const worker = "learn-mcp-step-19";
  return {
    worker,
    host: new URL(ORIGINS.production).host,
    auth: `${worker}-auth`,
    settings: `${worker}-settings`,
    hyperdriveShared: `${worker}-shared`,
    hyperdriveEnterprise: `${worker}-enterprise`,
    orderImports: `${worker}-order-imports`,
    orderImportsDlq: `${worker}-order-imports-dlq`,
    events: `${worker}-events`,
    eventsDlq: `${worker}-events-dlq`,
    salesReportWorkflow: `${worker}-sales-report`,
    neonBranch: "step-19",
  } as const;
}
export type ResourceNames = ReturnType<typeof resourceNames>;

/**
 * Which environment this Worker runs as. With one environment the answer is
 * always production (the local "development" and "test" modes reuse its names,
 * never its data: their bindings are local).
 */
export function deployEnvOf(_env: { DEPLOY_ENV?: string }): DeployEnv {
  return "production";
}
