import { tracing } from "cloudflare:workers";
import { z } from "zod";

type AttributeValue = string | number | boolean;
type Attributes = Readonly<Record<string, AttributeValue | undefined>>;

/** A W3C trace id: 32 lowercase hex digits. All zeros means "not traced". */
export const traceIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

/** True where the runtime offers the custom spans API (it may not in local tools). */
function hasTracing(): boolean {
  return typeof tracing?.enterSpan === "function";
}

/** Sets the attributes that have a value. */
function setAll(
  span: { setAttribute(key: string, value: AttributeValue): unknown },
  attributes: Attributes,
): void {
  for (const [key, value] of Object.entries(attributes))
    if (value !== undefined) span.setAttribute(key, value);
}

/**
 * Runs fn inside a named span that ends when fn settles. A thrown error is
 * recorded on the span by its NAME only (messages can hold data), then rethrown.
 */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: () => Promise<T>,
): Promise<T> {
  if (!hasTracing()) return fn();
  return tracing.enterSpan(name, async (span) => {
    setAll(span, attributes);
    try {
      const result = await fn();
      span.setStatus({ code: "ok" });
      return result;
    } catch (error) {
      span.setAttribute("error.type", "operation_failed");
      span.setStatus({ code: "error" });
      throw error;
    }
  });
}
