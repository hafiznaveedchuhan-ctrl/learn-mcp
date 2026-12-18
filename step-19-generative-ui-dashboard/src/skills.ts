/**
 * Step 10: the ONE place the server knows about its skills (Skills over MCP,
 * the io.modelcontextprotocol/skills extension, SEP-2640).
 *
 * The SDK (@modelcontextprotocol/server/ext/skills) handles the protocol:
 * skills/list, skills/get, reading skill files through resources/read (the
 * skill:// resource template), the capability, digests and the limits. We
 * decide only two things here:
 *
 *   1. WHICH skills each caller may see:
 *      - Phase C: the shared monthly-sales-review skill, the same bytes for
 *        every company (bundled from skills/, no company data);
 *      - Phase D: company-playbook, built per request from the CALLER's
 *        company playbook (src/playbook.ts, through forTenant). Its URI is the
 *        same for everyone and names no company: what it returns depends only
 *        on the verified token, so there is no other company's URI to guess.
 *        It is listed only when the caller's company has saved a playbook.
 *   2. The CACHE SCOPE. Every result is "private" with ttlMs 0, because the
 *      list and the playbook depend on the caller: no shared cache may ever
 *      hand one company's answer to another.
 *
 * The extension has no version field, so a changed playbook is a changed
 * SKILL.md: new bytes, a new digest, and clients ask for approval again.
 *
 * The SDK allows ONE skills extension per server, so every skill comes from
 * the one SkillSource below. createMcpHandler builds a fresh server per
 * request; attachSkills() attaches the same module-level extension to each.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension, skillEntry, type Skill, type SkillReadResult, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import monthlySalesReviewMd from "../skills/monthly-sales-review/SKILL.md?raw";
import salesDashboardMd from "../skills/sales-dashboard/SKILL.md?raw";
import type { CallContext } from "./identity";
import { PLAYBOOK_SKILL_NAME, getPlaybook, renderPlaybookSkill } from "./playbook";

/** Shared skills: bundled with the Worker, versioned in git next to the tools they use. */
export const SHARED_SKILL_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "monthly-sales-review": { "SKILL.md": monthlySalesReviewMd },
  // Step 19: which question gets which screen (DASHBOARD.md). Shared, no company data.
  "sales-dashboard": { "SKILL.md": salesDashboardMd },
};

/** The per-company skill's one file. Same URI for every company; the content is the caller's. */
export const PLAYBOOK_SKILL_URI = `skill://${PLAYBOOK_SKILL_NAME}/SKILL.md`;

/** The MCP cache hint on every skills result: never shared between callers. */
export const SKILLS_CACHE_HINT = { cacheScope: "private", ttlMs: 0 } as const;

/** Builds every shared entry (digests, sizes, frontmatter checks). Same input, same bytes: no company data. */
async function sharedEntries(): Promise<Skill[]> {
  return Promise.all(Object.entries(SHARED_SKILL_FILES).map(([path, files]) => skillEntry(path, { ...files })));
}

/** The text of one shared skill file, from its skill:// URI, or undefined if we don't serve it. */
function sharedFile(uri: string): string | undefined {
  const match = /^skill:\/\/([a-z0-9-]+)\/(.+)$/.exec(uri);
  if (!match) return undefined;
  const [, skill, path] = match;
  const files = Object.hasOwn(SHARED_SKILL_FILES, skill!) ? SHARED_SKILL_FILES[skill!] : undefined;
  return files && Object.hasOwn(files, path!) ? files[path!] : undefined;
}

/** The caller's company-playbook SKILL.md, or undefined if its company has no playbook. */
async function playbookText(ctx: CallContext): Promise<string | undefined> {
  const playbook = await getPlaybook(ctx);
  return playbook ? renderPlaybookSkill(playbook) : undefined;
}

/** The caller's company-playbook entry (with its digest), or undefined. */
async function playbookEntry(ctx: CallContext): Promise<Skill | undefined> {
  const text = await playbookText(ctx);
  return text === undefined ? undefined : skillEntry(PLAYBOOK_SKILL_NAME, { "SKILL.md": text });
}

const source: SkillSource = {
  async list(_params, ctx) {
    const playbook = await playbookEntry(ctx);
    return { skills: [...(await sharedEntries()), ...(playbook ? [playbook] : [])] };
  },
  async get(uri, ctx) {
    if (uri === PLAYBOOK_SKILL_URI) return playbookEntry(ctx);
    return (await sharedEntries()).find((skill) => skill.uri === uri);
  },
  async read(uri, ctx): Promise<SkillReadResult | undefined> {
    const text = uri === PLAYBOOK_SKILL_URI ? await playbookText(ctx) : sharedFile(uri);
    return text === undefined ? undefined : { text, mimeType: "text/markdown" };
  },
  // No listResources: skill files are found through skills/list, not
  // resources/list, which stays exactly the widget pages (test S1).
};

/** Module level: built once, attached to every per-request server. It holds no data, only the source. */
const skills = new SkillsExtension({ source, cacheHint: SKILLS_CACHE_HINT, strict: true });

/** Serves the skills on one per-request server (call before it connects). */
export function attachSkills(server: McpServer): void {
  skills.attach(server);
}
