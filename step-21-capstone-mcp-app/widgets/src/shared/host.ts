/**
 * Step 09: the one way every widget talks to its host (shared, not a widget:
 * this folder has no index.html, so widgets/build.ts skips it).
 *
 * Standard MCP Apps API only (@modelcontextprotocol/ext-apps): no
 * client-specific calls, so the same widget works in Claude and ChatGPT.
 */
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";

/** A tool result as the widget sees it (the parts we use). */
export interface ToolResultView {
  isError: boolean;
  /** The first text block: the tool's own summary or error message. */
  text: string;
  structuredContent: unknown;
}

/** What the hook gives a widget. */
export interface HostApp {
  /** Null until connected (or when not inside an MCP Apps host). */
  app: App | null;
  /** The arguments the model called the tool with (for example list_orders' filters). */
  toolInput: Record<string, unknown> | undefined;
  /** The latest tool result, or undefined while it is still running. */
  toolResult: ToolResultView | undefined;
  /** Set when connecting to the host failed. */
  connectError: string | undefined;
}

/** The first text block of a tool result ("" when there is none). */
export function firstText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text"
    ) {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
  }
  return "";
}

/** A CallToolResult-shaped value, as the widget shows it. */
export function toResultView(result: {
  isError?: boolean;
  content?: unknown;
  structuredContent?: unknown;
}): ToolResultView {
  return {
    isError: result.isError === true,
    text: firstText(result.content),
    structuredContent: result.structuredContent,
  };
}

type HostContext = ReturnType<App["getHostContext"]>;

/** Follow the host's light or dark mode and its colour and font variables. */
function applyHostContext(ctx: HostContext): void {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

/**
 * Connects ONE App to the host for the widget's lifetime. Every handler is
 * registered BEFORE connect(), as the ext-apps docs require.
 */
export function useHostApp(name: string): HostApp {
  const [app, setApp] = useState<App | null>(null);
  const [toolInput, setToolInput] = useState<Record<string, unknown>>();
  const [toolResult, setToolResult] = useState<ToolResultView>();
  const [connectError, setConnectError] = useState<string>();

  useEffect(() => {
    let closed = false;
    const created = new App({ name, version: "1.0.0" });
    created.ontoolinput = (params) => {
      if (!closed)
        setToolInput((params.arguments ?? {}) as Record<string, unknown>);
    };
    created.ontoolresult = (result) => {
      if (!closed) setToolResult(toResultView(result));
    };
    created.onhostcontextchanged = applyHostContext;
    created
      .connect()
      .then(() => {
        if (closed) return;
        applyHostContext(created.getHostContext());
        setApp(created);
      })
      .catch(() => {
        if (!closed)
          setConnectError(
            "This page must be opened by an AI app that shows MCP Apps.",
          );
      });
    return () => {
      closed = true;
    };
  }, [name]);

  return { app, toolInput, toolResult, connectError };
}

/** Names in tool results are wrapped «like this» to warn the MODEL about user-typed text; people don't need the marks. */
export function displayText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/^«([\s\S]*)»$/, "$1");
}
