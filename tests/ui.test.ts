import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { CORE_TOOLS } from "../src/core/tools.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
import { createUiServer } from "../src/ui/server.ts";

test("Mission Control HTML satisfies WCAG 2.2 AA structural accessibility requirements", () => {
  const html = renderMissionControlHtml("/workspace/demo");

  // Skip link as first child of <body> and main landmark target
  assert.match(html, /<body\b[^>]*>\s*<a class="skip-link" href="#main-content">Skip to main content<\/a>/);
  assert.match(html, /<main id="main-content" class="main" tabindex="-1">/);

  // Navigation landmark
  assert.match(html, /<nav class="topbar-actions" aria-label="Dashboard actions">/);

  // Heading hierarchy: 1 h1 and 5 h2 headings
  const h1Matches = html.match(/<h1\b[^>]*>.*?<\/h1>/g) ?? [];
  const h2Matches = html.match(/<h2\b[^>]*>.*?<\/h2>/g) ?? [];
  assert.equal(h1Matches.length, 1);
  assert.ok(h1Matches[0].includes("Super CLI"));
  assert.equal(h2Matches.length, 5);
  for (const title of [
    "Runtime Status",
    "Manifesto Doctor",
    "Secret Scanner",
    "CLI Command Runner",
    "MCP JSON-RPC 2.0 Inspector",
  ]) {
    assert.ok(
      h2Matches.some((h) => h.includes(title)),
      `Expected <h2> heading for ${title}`,
    );
  }

  // Programmatic label for textarea#mcp-req and hidden decorative icons
  assert.ok(html.includes('<label for="mcp-req">REQUEST PAYLOAD</label>'));
  assert.match(html, /<textarea\b[^>]*id="mcp-req"/);
  assert.match(html, /<span class="dot-pulse" aria-hidden="true"><\/span>/);
  assert.match(html, /<svg class="workspace-icon" aria-hidden="true"/);
  assert.ok(html.includes('<span aria-hidden="true">▶</span>'));

  // Focus-visible indicator with @supports fallback and no bare outline: none
  assert.ok(html.includes(":focus-visible"));
  assert.ok(html.includes("@supports not selector(:focus-visible)"));
  assert.equal(html.includes("outline: none"), false);

  // ARIA tablist, tab states, keyboard navigation, and toggle pressed state
  assert.ok(html.includes('role="tablist" aria-label="CLI commands"'));
  assert.ok(html.includes('role="tablist" aria-label="Inspector sections"'));
  assert.ok(html.includes('role="tablist" aria-label="Request editor mode"'));
  assert.ok(html.includes("btn.setAttribute('role', 'tab')"));
  assert.ok(html.includes("btn.setAttribute('aria-controls', 'cli-output')"));
  assert.ok(html.includes('id="json-toggle" type="button" class="btn-secondary mono" aria-pressed="false"'));
  assert.ok(html.includes("ArrowRight"));
  assert.ok(html.includes("ArrowLeft"));
  assert.ok(html.includes("setAttribute('aria-selected'"));
  assert.ok(html.includes("setAttribute('aria-pressed'"));

  // Live regions on dynamic panes and alert switching on flagged scan banner
  assert.match(html, /id="doctor-badge"[^>]*role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(html, /id="scan-banner"[^>]*role="status" aria-live="polite" aria-atomic="true"/);
  assert.ok(html.includes("scanBanner.setAttribute('role', 'alert')"));
  assert.match(html, /id="cli-output"[^>]*role="status" aria-live="polite"/);
  assert.match(html, /id="mcp-res"[^>]*role="status" aria-live="polite"/);
  assert.match(html, /id="mcp-resource-content"[^>]*role="status" aria-live="polite"/);

  // AA contrast token for --text-muted
  assert.ok(html.includes("--text-muted: #7a8ca4;"));
  assert.equal(html.includes("#64748b"), false);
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

    for (const { tool, args } of [
      { tool: "super_mesh", args: { path: repoRoot, strict: false } },
      { tool: "super_verify", args: { path: repoRoot } },
      { tool: "super_forge", args: { sector: "retail", path: repoRoot, execute: false } },
    ]) {
      const apiRunRes = await fetch(`${baseUrl}/api/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool, arguments: args }),
      });
      assert.equal(apiRunRes.status, 200);
      const apiRunPayload = (await apiRunRes.json()) as { ok: boolean; summary: string };
      assert.equal(apiRunPayload.ok, true, `Expected /api/run ${tool} to succeed`);
      assert.ok(apiRunPayload.summary.length > 0);

      const apiMcpRes = await fetch(`${baseUrl}/api/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: tool,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      });
      assert.equal(apiMcpRes.status, 200);
      const apiMcpPayload = (await apiMcpRes.json()) as {
        jsonrpc: string;
        id: string;
        result: { isError: boolean; content: Array<{ type: string; text: string }> };
      };
      assert.equal(apiMcpPayload.jsonrpc, "2.0");
      assert.equal(apiMcpPayload.id, tool);
      assert.equal(apiMcpPayload.result.isError, false, `Expected /api/mcp ${tool} to succeed`);
      assert.ok(apiMcpPayload.result.content[0]?.text.length > 0);
    }
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("UI server discovers all tools and resources via /api/mcp and surfaces live error responses", async () => {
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

    // Live HTML should be in explicit live mode without hardcoded tool lists or silent demo fallback.
    const liveHtml = await (await fetch(`${baseUrl}/`)).text();
    assert.ok(liveHtml.includes('data-mission-control-mode="live"'));
    assert.ok(liveHtml.includes('const MISSION_CONTROL_MODE = "live"'));
    assert.ok(!liveHtml.includes("3/3 SYNCED"));
    assert.ok(!liveHtml.includes("pages-demo"));
    assert.ok(!liveHtml.includes("localFallbackRun"));
    assert.ok(!liveHtml.includes('<option value="super_status">'));
    assert.ok(liveHtml.includes("tools/list"));
    assert.ok(liveHtml.includes("resources/list"));
    assert.ok(liveHtml.includes("resources/read"));
    assert.ok(liveHtml.includes("mcp-tool-form"));
    assert.ok(liveHtml.includes("mcp-error-panel"));

    // initialize
    const initRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string } };
    assert.equal(initJson.result.protocolVersion, "2025-03-26");

    // tools/list returns all 6 CORE_TOOLS with inputSchema
    const toolsRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(toolsRes.status, 200);
    const toolsJson = (await toolsRes.json()) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
    };
    assert.equal(toolsJson.result.tools.length, CORE_TOOLS.length);
    const discoveredNames = toolsJson.result.tools.map((t) => t.name);
    for (const tool of CORE_TOOLS) {
      assert.ok(discoveredNames.includes(tool.name), `Expected tools/list to include ${tool.name}`);
    }
    const forgeSchema = toolsJson.result.tools.find((t) => t.name === "super_forge")?.inputSchema;
    assert.ok(forgeSchema && "sector" in forgeSchema.properties && "execute" in forgeSchema.properties);

    // resources/list + resources/read
    const resListRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} }),
    });
    assert.equal(resListRes.status, 200);
    const resListJson = (await resListRes.json()) as {
      result: { resources: Array<{ uri: string; mimeType: string }> };
    };
    assert.ok(resListJson.result.resources.some((r) => r.uri === "super://runtime"));

    const resReadRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "resources/read",
        params: { uri: "super://runtime" },
      }),
    });
    assert.equal(resReadRes.status, 200);
    const resReadJson = (await resReadRes.json()) as {
      result: { contents: Array<{ uri: string; text: string }> };
    };
    assert.equal(resReadJson.result.contents[0].uri, "super://runtime");
    const runtimeMeta = JSON.parse(resReadJson.result.contents[0].text) as { backend: string };
    assert.equal(runtimeMeta.backend, "phase1-ts");

    // Invalid JSON returns HTTP 400 parse error
    const badJsonRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-valid-json",
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonPayload = (await badJsonRes.json()) as { error: { code: number } };
    assert.equal(badJsonPayload.error.code, -32700);

    // Unknown JSON-RPC method returns -32601 error
    const unknownMethodRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "unknown/method", params: {} }),
    });
    assert.equal(unknownMethodRes.status, 200);
    const unknownMethodJson = (await unknownMethodRes.json()) as { error: { code: number; message: string } };
    assert.equal(unknownMethodJson.error.code, -32601);

    // Tool returning ok: false sets isError: true
    const errToolRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "super_doctor", arguments: { path: resolve(repoRoot, "__nonexistent_dir__") } },
      }),
    });
    assert.equal(errToolRes.status, 200);
    const errToolJson = (await errToolRes.json()) as { result: { isError: boolean } };
    assert.equal(errToolJson.result.isError, true);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("renderMissionControlHtml renders explicit demo mode with all registered tools", () => {
  const demoHtml = renderMissionControlHtml("superhypersource/super-cli", { mode: "demo" });
  assert.ok(demoHtml.includes('data-mission-control-mode="demo"'));
  assert.ok(demoHtml.includes('const MISSION_CONTROL_MODE = "demo"'));
  assert.ok(demoHtml.includes('id="demo-mode-badge"'));
  assert.ok(demoHtml.includes("DEMO MODE"));
  assert.ok(demoHtml.includes("super://runtime"));
  for (const tool of CORE_TOOLS) {
    assert.ok(demoHtml.includes(tool.name), `Expected demo HTML to include ${tool.name}`);
  }
});
