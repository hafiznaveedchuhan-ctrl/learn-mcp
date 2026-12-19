/**
 * Step 19: the config deploys ONE Worker of its own, and shares nothing with
 * step 18, which stays live while it is graded. A unit test of
 * src/environments.ts, the one source of the Worker's names, origin and
 * resource ids (cloudflare.config.ts reads it). No database, no network.
 *
 *   CF-1 every resource name carries step 19's Worker name, and none is a
 *        step 18 name or a staging name
 *   CF-2 every resource id is a real id (no placeholder of zeros can reach a
 *        deploy), used once, and none is one of step 18's ids
 *   CF-3 the origin is https on learn-mcp-step-20's workers.dev address, not
 *        one of step 18's custom domains
 *   CF-4 deployEnvOf: every mode selects the one environment
 *   CF-5 no secret-looking value sits in the table (ids and names only)
 */
import { describe, expect, it } from "vitest";
import { DEPLOY_ENVS, ORIGINS, RESOURCE_IDS, deployEnvOf, resourceNames } from "../src/environments";

const names = resourceNames("production");

/** Step 18's production and staging ids (step-18-deploy-and-test/src/environments.ts) and step 19's (step-19-generative-ui-dashboard/src/environments.ts). Step 20 must reuse none. */
const STEP_18_IDS = [
  "43d5ce1e-fe1a-4ac2-8b1f-e4dcf94901af",
  "2ca085003f1c451d9cf6dc663f6766f8",
  "e7c35331eef4430f9f88352b6ac3d406",
  "ca8746edd91b48dd87c81d2322665a15",
  "c24717a4-f04a-4a91-a5d7-eb9d4afdce63",
  "6cb9f03b3fb64e32a7f0dff2a3ce32ac",
  "8c3a509f1244444d87dbf8358bc9a177",
  "4d027569bf3d45ef9309e9b6abff0f4f",
  "622ac17b-a05c-42ac-adfd-8741c87a584c",
  "c3c34dc9e59e4624ace360644c90dc43",
  "eaaf6ca8a1d84320b9ad1fb3b538701c",
  "6d1d63f4c98e451799b2fe6dd7ef1150",
];

describe("step 19 environment", () => {
  it("CF-1 every name is step 19's own", () => {
    expect(DEPLOY_ENVS).toEqual(["production"]);
    expect(names.worker).toBe("learn-mcp-step-20");
    expect(names.neonBranch).toBe("step-20");
    for (const [key, value] of Object.entries(names)) {
      if (key === "host" || key === "neonBranch") continue;
      expect(String(value), `name "${key}"`).toMatch(/^learn-mcp-step-20(-|$)/);
    }
    for (const value of Object.values(names)) {
      expect(String(value)).not.toContain("step-18");
      expect(String(value)).not.toContain("staging");
    }
  });

  it("CF-2 ids are real, used once, and none is step 18's or step 19's", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const hex32 = /^[0-9a-f]{32}$/;
    const ids = RESOURCE_IDS.production;
    expect(ids.d1, "d1").toMatch(uuid);
    expect(ids.kv, "kv").toMatch(hex32);
    expect(ids.hyperdriveShared, "hyperdriveShared").toMatch(hex32);
    expect(ids.hyperdriveEnterprise, "hyperdriveEnterprise").toMatch(hex32);
    const values = Object.values(ids);
    for (const id of values) {
      expect(id, "a placeholder id").not.toMatch(/^[0-]+$/);
      expect(STEP_18_IDS, `id ${id} belongs to step 18`).not.toContain(id);
    }
    expect(new Set(values).size).toBe(values.length);
  });

  it("CF-3 the origin is step 19's workers.dev address", () => {
    const url = new URL(ORIGINS.production);
    expect(url.protocol).toBe("https:");
    expect(url.host).toBe("learn-mcp-step-20.hafiznaveedchuhan.workers.dev");
    expect(url.host).not.toContain("ibrahimtoppicks.com");
    expect(url.pathname).toBe("/");
    expect(names.host).toBe(url.host);
  });

  it("CF-4 deployEnvOf always picks the one environment", () => {
    for (const value of ["production", "development", "test", "staging", "", undefined]) {
      expect(deployEnvOf({ DEPLOY_ENV: value })).toBe("production");
    }
  });

  it("CF-5 the table holds no secret", () => {
    const text = JSON.stringify({ ORIGINS, RESOURCE_IDS });
    expect(text).not.toMatch(/postgres(ql)?:\/\//i);
    expect(text).not.toMatch(/password|secret|token|api[_-]?key/i);
  });
});
