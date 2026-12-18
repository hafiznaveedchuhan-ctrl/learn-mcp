/**
 * Step 16: helpers for the confirmed tools (remove_member, clear_draft,
 * approve_report, add_policy_document when it replaces). See src/confirm.ts.
 *
 * - callConfirmed(): the two-call fallback a client without elicitation uses:
 *   call once, read confirmation_token, call again with it and the typed word.
 * - formCall(): one request from a client that DECLARES elicitation (2026-07-28),
 *   optionally carrying the form's answer and the echoed requestState.
 */
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";

/** The fallback's first answer, as tools return it. */
export interface ConfirmationNeeded {
  confirmation_required: true;
  confirmation_token: string;
  expect: string;
}

/** The confirmation a first call returned, or undefined if the call did something else. */
export function confirmationOf(result: RpcResult<ToolResult>): ConfirmationNeeded | undefined {
  const sc = result.result?.structuredContent as Partial<ConfirmationNeeded> | undefined;
  return sc?.confirmation_required === true && typeof sc.confirmation_token === "string"
    ? (sc as ConfirmationNeeded)
    : undefined;
}

/**
 * Runs the two-call fallback: the first call must ask for confirmation (it
 * throws otherwise, so a test can't pass by accident), then the second call
 * sends the token and `typed` (default: exactly the word the server expects).
 */
export async function callConfirmed(
  token: string,
  tool: string,
  args: Record<string, unknown>,
  typed?: string,
): Promise<RpcResult<ToolResult>> {
  const first = await callTool(token, tool, args);
  const needed = confirmationOf(first);
  if (!needed) {
    throw new Error(`${tool}: expected a confirmation request, got ${JSON.stringify(first.result ?? first.error)}`);
  }
  return callTool(token, tool, {
    ...args,
    confirmation_token: needed.confirmation_token,
    confirm_text: typed ?? needed.expect,
  });
}

/**
 * Like callConfirmed, but when the first call does NOT ask (for example a
 * refusal that comes before the confirmation, or a new document), returns it.
 */
export async function callConfirmedIfAsked(
  token: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<RpcResult<ToolResult>> {
  const first = await callTool(token, tool, args);
  const needed = confirmationOf(first);
  if (!needed) return first;
  return callTool(token, tool, { ...args, confirmation_token: needed.confirmation_token, confirm_text: needed.expect });
}

/** The input_required result of a form round. */
export interface InputRequired {
  resultType?: string;
  requestState?: string;
  inputRequests?: Record<string, { method?: string; params?: { message?: string; requestedSchema?: unknown } }>;
}

/**
 * One tools/call from a client that declares elicitation. Pass `answer` and
 * `requestState` for the retry; `action` defaults to accept.
 */
export function formCall(
  token: string,
  tool: string,
  args: Record<string, unknown>,
  retry?: { requestState: string; answer?: string; action?: "accept" | "decline" | "cancel" },
): Promise<RpcResult<ToolResult & InputRequired>> {
  const params: Record<string, unknown> = { name: tool, arguments: args };
  if (retry) {
    params.requestState = retry.requestState;
    const action = retry.action ?? "accept";
    params.inputResponses = {
      confirm: action === "accept" ? { action, content: { confirm: retry.answer ?? "" } } : { action },
    };
  }
  return mcpRequest<ToolResult & InputRequired>(token, "tools/call", params, tool, { elicitation: {} });
}
