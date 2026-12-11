import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
import { createUiServer } from "../src/ui/server.ts";

test("Mission Control embeds tokenized dashboard.css without unused vars, hardcoded colors, or inline styles", () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const css = readFileSync(resolve(repoRoot, "src/ui/dashboard.css"), "utf8");
  const tsSource = readFileSync(resolve(repoRoot, "src/ui/dashboard.ts"), "utf8");
  const html = renderMissionControlHtml("superhypersource/super-cli");

  // Extracted CSS is embedded in rendered HTML for standalone Pages builds
  assert.ok(html.includes(css), "Expected rendered HTML to embed dashboard.css");

  // Zero inline style attributes in dashboard.ts or rendered HTML
  assert.doesNotMatch(tsSource, /\bstyle=/, "dashboard.ts must not contain inline style attributes");
  assert.doesNotMatch(html, /\bstyle=/, "rendered HTML must not contain inline style attributes");

  // Zero unused CSS custom properties in :root
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, "Expected :root block in dashboard.css");
  const definedVars = [...rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]);
  assert.ok(definedVars.length > 0);
  const bodyCss = css.slice(rootMatch.index! + rootMatch[0].length);
  for (const varName of definedVars) {
    assert.ok(bodyCss.includes(`var(${varName})`), `Unused CSS variable in dashboard.css: ${varName}`);
  }
  assert.equal(css.includes("--amber"), false, "Unused --amber variables must be removed");

  // Zero hardcoded hex/rgba/rgb/hsl colors outside :root
  assert.doesNotMatch(bodyCss, /#[0-9a-fA-F]{3,8}\b/, "Hardcoded hex color found outside :root");
  assert.doesNotMatch(bodyCss, /\brgba?\s*\(/i, "Hardcoded rgb()/rgba() color found outside :root");
  assert.doesNotMatch(bodyCss, /\bhsla?\s*\(/i, "Hardcoded hsl()/hsla() color found outside :root");

  // Keyboard focus rules present for interactive controls including .mcp-select
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.mcp-select:focus-visible/);
});

test("UI server serves Mission Control HTML and executes live tools + MCP calls", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const server = createUiServer({
    cwd: repoRoot,
    backend: createRuntimeBackend(),
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes("Super CLI"));
    assert.ok(html.includes("MCP JSON-RPC 2.0 Inspector"));

    const runRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "super_doctor", arguments: { path: repoRoot } }),
    });
    assert.equal(runRes.status, 200);
    const runPayload = (await runRes.json()) as { ok: boolean; data: { healthy: boolean } };
    assert.equal(runPayload.ok, true);
    assert.equal(runPayload.data.healthy, true);

    const mcpRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "super_status", arguments: {} },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpPayload = (await mcpRes.json()) as { jsonrpc: string; id: number; result: { isError: boolean } };
    assert.equal(mcpPayload.jsonrpc, "2.0");
    assert.equal(mcpPayload.id, 7);
    assert.equal(mcpPayload.result.isError, false);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
