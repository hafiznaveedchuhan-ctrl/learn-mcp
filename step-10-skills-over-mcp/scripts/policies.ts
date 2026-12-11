// Step 08, Phase E: the policy format now lives in src/policy-format.ts, so the
// embed script and the add_policy_document tool read documents the same way.
export { parsePolicy, type PolicyDocument, type PolicyRule } from "../src/policy-format.ts";
