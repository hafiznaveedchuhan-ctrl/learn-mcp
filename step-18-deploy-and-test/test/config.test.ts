/**
 * Step 18 (README prompt 3): staging and production are separate environments,
 * and the config that builds them can't quietly share anything. A unit test of
 * src/environments.ts, the one source of every environment's names, origin and
 * resource ids (cloudflare.config.ts reads it). No database, no network.
 *
 *   CF-1 every resource name differs between staging and production, and each
 *        name carries its own environment ("-staging" only in staging)
 *   CF-2 every resource id differs between staging and production, and is a
 *        real id (no PENDING placeholder can reach a deploy)
 *   CF-3 each origin is https on the ibrahimtoppicks.com custom domain, the two
 *        hosts differ, and neither is a workers.dev URL
 *   CF-4 deployEnvOf: only "staging" selects staging; production, development,
 *        test and a missing value all select production's names
 *   CF-5 no secret-looking value sits in the shared table (ids and names only)
 */
import { describe, expect, it } from "vitest";
import { DEPLOY_ENVS, ORIGINS, RESOURCE_IDS, deployEnvOf, resourceNames } from "../src/environments";

const production = resourceNames("production");
const staging = resourceNames("staging");

describe("step 18 environments", () => {
  it("CF-1 names are separate per environment", () => {
    for (const key of Object.keys(production) as Array<keyof typeof production>) {
      expect(staging[key], `name "${key}" is shared`).not.toBe(production[key]);
      expect(String(production[key])).not.toContain("staging");
    }
    expect(staging.worker).toBe("learn-mcp-step-18-staging");
    expect(production.worker).toBe("learn-mcp-step-18");
    expect(staging.neonBranch).toBe("step-18-staging");
    expect(production.neonBranch).toBe("step-18");
  });

  it("CF-2 ids are separate and real", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const hex32 = /^[0-9a-f]{32}$/;
    const seen = new Set<string>();
    for (const env of DEPLOY_ENVS) {
      const ids = RESOURCE_IDS[env];
      expect(ids.d1, `${env} d1`).toMatch(uuid);
      expect(ids.kv, `${env} kv`).toMatch(hex32);
      expect(ids.hyperdriveShared, `${env} hyperdriveShared`).toMatch(hex32);
      expect(ids.hyperdriveEnterprise, `${env} hyperdriveEnterprise`).toMatch(hex32);
      for (const id of Object.values(ids)) {
        expect(seen.has(id), `id ${id} is used twice`).toBe(false);
        seen.add(id);
      }
    }
  });

  it("CF-3 origins are the custom domains", () => {
    const hosts = DEPLOY_ENVS.map((env) => new URL(ORIGINS[env]));
    for (const url of hosts) {
      expect(url.protocol).toBe("https:");
      expect(url.host.endsWith(".ibrahimtoppicks.com")).toBe(true);
      expect(url.host).not.toContain("workers.dev");
      expect(url.pathname).toBe("/");
    }
    expect(new Set(hosts.map((u) => u.host)).size).toBe(DEPLOY_ENVS.length);
    expect(production.host).toBe("mcp.ibrahimtoppicks.com");
    expect(staging.host).toBe("mcp-staging.ibrahimtoppicks.com");
  });

  it("CF-4 deployEnvOf picks staging only for staging", () => {
    expect(deployEnvOf({ DEPLOY_ENV: "staging" })).toBe("staging");
    for (const value of ["production", "development", "test", "STAGING", "", undefined]) {
      expect(deployEnvOf({ DEPLOY_ENV: value })).toBe("production");
    }
  });

  it("CF-5 the shared table holds no secret", () => {
    const text = JSON.stringify({ ORIGINS, RESOURCE_IDS });
    expect(text).not.toMatch(/postgres(ql)?:\/\//i);
    expect(text).not.toMatch(/password|secret|token|api[_-]?key/i);
  });
});
