/**
 * Step 09, Phase B: a PLACEHOLDER widget that only proves the build pipeline
 * (React + ext-apps' App -> one self-contained HTML file -> a string the
 * Worker can import). No tool points at it; the real widgets start in Phase C.
 *
 * Standard MCP Apps API only (@modelcontextprotocol/ext-apps), nothing
 * client-specific. Untrusted text is rendered by React as TEXT, never as HTML.
 */
import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

/** The first text block of a tool result, if there is one. */
function firstText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
  }
  return undefined;
}

function PipelineCheck() {
  const [status, setStatus] = useState("Connecting to the host…");
  const [resultText, setResultText] = useState<string>();

  useEffect(() => {
    const app = new App({ name: "PipelineCheck", version: "1.0.0" });
    // Register every handler BEFORE connect().
    app.ontoolresult = (result) => setResultText(firstText(result.content));
    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };
    app
      .connect()
      .then(() => {
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        setStatus("Connected to the host.");
      })
      .catch(() => setStatus("Not inside an MCP Apps host."));
  }, []);

  return (
    <>
      <h1>Widget pipeline OK</h1>
      <p className="sub">{status}</p>
      {resultText !== undefined && <p>{resultText}</p>}
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <PipelineCheck />
    </StrictMode>,
  );
}
