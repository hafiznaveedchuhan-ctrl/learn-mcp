/**
 * Step 16: confirmations for destructive and irreversible tools (README prompt
 * 4, SECURITY.md R3 and R4, book field guide F8).
 *
 * The tool asks the PERSON (not the model) to type a word that proves they read
 * what will happen: the member's email, CLEAR, the report's period, the
 * document's title. The model can't skip it: until the typed word comes back
 * with a valid sealed state, the tool writes nothing.
 *
 * Two ways to ask, one sealed state:
 *   1. Elicitation form (MCP multi round-trip request): for a 2026-07-28
 *      ("modern") request from a client that declares elicitation, the tool
 *      returns input_required with a one-field form and a sealed requestState.
 *      The client shows the form and retries with the answer and the state;
 *      the SDK seam verifies the state BEFORE the tool runs again.
 *   2. Two-call fallback, for every other client (older protocol, or no
 *      elicitation): the first call writes nothing and returns a summary plus
 *      the same sealed state as `confirmation_token`; the second call must send
 *      it back with `confirm_text`, and the tool verifies it itself.
 *
 * What is sealed (createRequestStateCodec, HMAC-SHA256 with REQUEST_STATE_KEY,
 * a Worker secret of at least 32 bytes, expiry 5 minutes):
 *   - bind (checked by the codec, never sent in clear):
 *       <company id> \0 <user id> \0 <JSON-RPC method, "tools/call">
 *     so a state minted for one person in one company fails for anyone else,
 *     including the same person acting for another company;
 *   - payload (signed, readable by the client, so no secrets in it):
 *       { tool, argsHash, expect }
 *     tool = the tool's name; argsHash = SHA-256 of the canonical JSON of the
 *     tool's arguments without the confirmation fields, so changing any
 *     argument (another member, another draft) is refused; expect = the word
 *     the person must type.
 * The SDK seam only gives bind() the request's company/user context and
 * method, not the tool's name or arguments, so those are in the signed payload
 * and compared here. Signed means they can't be changed without the key.
 *
 * Never ask for a password, token or payment detail in a form: the only field
 * is the typed confirmation word.
 */
import { env } from "cloudflare:workers";
import {
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type InputRequiredResult,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity, type CallContext } from "./identity";
function clientSupportsElicitation(ctx: unknown) {
  const caps = (
    ctx as { mcpReq?: { envelope?: Record<string, { elicitation?: unknown }> } }
  ).mcpReq?.envelope?.["io.modelcontextprotocol/clientCapabilities"];
  return !!caps?.elicitation;
}

/** What the sealed state carries (signed, not encrypted: nothing secret). */
export interface ConfirmState {
  tool: string;
  argsHash: string;
  expect: string;
}

/** How long a confirmation stays valid. Short: the person is answering now. */
export const CONFIRM_TTL_SECONDS = 300;

/** The tool inputs the fallback adds, and which are left out of argsHash. */
export const CONFIRMATION_FIELDS = [
  "confirmation_token",
  "confirm_text",
] as const;

/** The two optional inputs each confirmed tool adds to its schema. */
export const confirmationInputs = {
  confirmation_token: z
    .string()
    .max(2048)
    .optional()
    .describe(
      "Only on the SECOND call: the confirmation_token the first call returned. Leave it out the first time.",
    ),
  confirm_text: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Only on the SECOND call: exactly what the USER typed to confirm. Never fill it in yourself.",
    ),
};

/** The one-field form. Only a confirmation word: never a password, token or payment detail. */
const confirmForm = z.object({
  confirm: z
    .string()
    .max(200)
    .describe("Type the word shown above to confirm, exactly."),
});

/** The request's era, from createMcpHandler's factory: "modern" is the 2026-07-28 protocol. */
export type Era = "legacy" | "modern";

/**
 * The binding value: company, user and method, joined with NUL so no part can
 * run into the next. The codec stores only an HMAC tag of it, never this text.
 */
export function bindValue(ctx: ServerContext): string {
  const { orgId, userId } = requireIdentity(ctx as unknown as CallContext);
  return [orgId, userId, ctx.mcpReq.method].join("\0");
}

let cached: { key: string; codec: RequestStateCodec<ConfirmState> } | undefined;

/**
 * The codec for the current key, or undefined when the key is missing or under
 * 32 bytes (then confirmed tools refuse: fail closed, never unsealed).
 */
export function confirmCodec(): RequestStateCodec<ConfirmState> | undefined {
  const key = (env as unknown as { REQUEST_STATE_KEY?: string })
    .REQUEST_STATE_KEY;
  if (typeof key !== "string" || new TextEncoder().encode(key).length < 32)
    return undefined;
  if (cached?.key !== key) {
    cached = {
      key,
      codec: createRequestStateCodec<ConfirmState>({
        key,
        ttlSeconds: CONFIRM_TTL_SECONDS,
        bind: bindValue,
      }),
    };
  }
  return cached.codec;
}

/** For the SDK seam (McpServer options): refuses a bad requestState before any tool runs. */
export async function verifyRequestState(
  state: string,
  ctx: ServerContext,
): Promise<ConfirmState> {
  const codec = confirmCodec();
  if (!codec) throw new Error("not-configured");
  return codec.verify(state, ctx);
}

/** JSON with keys sorted at every level, so the same arguments always hash the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 (hex) of the arguments without the confirmation fields. */
export async function argsHash(args: Record<string, unknown>): Promise<string> {
  const rest = Object.fromEntries(
    Object.entries(args).filter(
      ([k]) => !(CONFIRMATION_FIELDS as readonly string[]).includes(k),
    ),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical(rest)),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Typed text matches when equal after trimming, ignoring case (emails and titles are case-insensitive here). */
export function typedMatches(typed: unknown, expected: string): boolean {
  return (
    typeof typed === "string" &&
    typed.trim().toLowerCase() === expected.trim().toLowerCase()
  );
}

/** What a confirmed tool tells requireConfirmation. */
export interface ConfirmSpec {
  tool: string;
  /** The tool's arguments as received (confirmation fields included; they are ignored in the hash). */
  args: Record<string, unknown>;
  /** One sentence: exactly what will happen, e.g. "remove ali@x.example (member) from your company". */
  consequence: string;
  /** The word the person must type. */
  expect: string;
  /** How to name that word to the person, e.g. "the member's email" or "CLEAR". */
  label: string;
}

type Refusal = {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
};
export type ConfirmOutcome =
  { ok: true } | { ok: false; result: Refusal | InputRequiredResult };

const refuse = (
  text: string,
  structuredContent?: Record<string, unknown>,
): ConfirmOutcome => ({
  ok: false,
  result: {
    isError: true,
    content: [{ type: "text", text }],
    ...(structuredContent ? { structuredContent } : {}),
  },
});

const NOTHING = "Nothing was changed.";

/** The checks both ways share, once the sealed state is known to be genuine and ours. */
async function checkState(
  spec: ConfirmSpec,
  state: ConfirmState | undefined,
  typed: unknown,
): Promise<ConfirmOutcome> {
  if (!state || state.tool !== spec.tool) {
    return refuse(
      `This confirmation is not for ${spec.tool}. ${NOTHING} Call ${spec.tool} again without a confirmation to start over.`,
    );
  }
  if (
    state.argsHash !== (await argsHash(spec.args)) ||
    state.expect !== spec.expect
  ) {
    return refuse(
      `The request changed after it was confirmed. ${NOTHING} Call ${spec.tool} again without a confirmation to start over.`,
    );
  }
  if (!typedMatches(typed, state.expect)) {
    return refuse(
      `What was typed does not match ${spec.label}. ${NOTHING} Ask the user to try again.`,
    );
  }
  return { ok: true };
}

/**
 * The gate a confirmed tool calls AFTER its own role check and BEFORE writing.
 * Returns { ok: true } only when the person has confirmed this exact request;
 * otherwise a result to return as is (a form request, the first fallback answer
 * or a refusal), and the tool must write nothing.
 */
export async function requireConfirmation(
  ctx: ServerContext,
  era: Era,
  spec: ConfirmSpec,
): Promise<ConfirmOutcome> {
  const codec = confirmCodec();
  if (!codec)
    return refuse(
      `Confirmations are not set up on this server, so ${spec.tool} is unavailable. ${NOTHING}`,
    );

  // Two-call fallback, second call: the tool verifies the token itself.
  const token = spec.args.confirmation_token;
  if (typeof token === "string") {
    let state: ConfirmState;
    try {
      state = await codec.verify(token, ctx);
    } catch {
      return refuse(
        `This confirmation is not valid: it expired (they last ${CONFIRM_TTL_SECONDS / 60} minutes), was changed, or was ` +
          `issued to another user or company. ${NOTHING} Call ${spec.tool} again without a confirmation to start over.`,
      );
    }
    return checkState(spec, state, spec.args.confirm_text);
  }

  // Elicitation form, retry: the seam already verified the sealed state.
  const sealed = ctx.mcpReq.requestState<ConfirmState>();
  if (sealed !== undefined) {
    const answer = acceptedContent(
      ctx.mcpReq.inputResponses,
      "confirm",
      confirmForm,
    );
    if (!answer) return refuse(`The user did not confirm. ${NOTHING}`);
    return checkState(spec, sealed, answer.confirm);
  }

  const state: ConfirmState = {
    tool: spec.tool,
    argsHash: await argsHash(spec.args),
    expect: spec.expect,
  };
  const sealedState = await codec.mint(state, ctx);
  const message = `This will ${spec.consequence}. It can't be undone by the assistant. To confirm, type ${spec.label}: ${spec.expect}`;

  // Elicitation form, first round: only a modern request from a client that can show forms.
  if (era === "modern" && clientSupportsElicitation(ctx)) {
    return {
      ok: false,
      result: inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message,
            requestedSchema: confirmForm,
          }),
        },
        requestState: sealedState,
      }),
    };
  }

  // Two-call fallback, first call: nothing is written; the model must ask the user.
  return refuse(
    `Confirmation needed. ${NOTHING} This will ${spec.consequence}. Ask the user to type ${spec.label} (${spec.expect}) ` +
      `to confirm. Only if they type it, call ${spec.tool} again with the same arguments plus confirm_text set to ` +
      `exactly what they typed and confirmation_token set to: ${sealedState} (valid for ${CONFIRM_TTL_SECONDS / 60} minutes).`,
    {
      confirmation_required: true,
      message,
      confirmation_token: sealedState,
      expect: spec.expect,
    },
  );
}
