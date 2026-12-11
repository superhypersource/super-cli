import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
import { createUiServer } from "../src/ui/server.ts";

test("Mission Control HTML satisfies WCAG 2.2 AA structural accessibility requirements", () => {
  const html = renderMissionControlHtml("/workspace/demo");

  // Skip link as first child of <body> and main landmark target
  assert.match(html, /<body>\s*<a class="skip-link" href="#main-content">Skip to main content<\/a>/);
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
  assert.match(
    html,
    /role="tab" aria-selected="true" aria-controls="cli-output" tabindex="0" data-cmd="status"/,
  );
  assert.match(
    html,
    /role="tab" aria-selected="false" aria-controls="cli-output" tabindex="-1" data-cmd="doctor"/,
  );
  assert.match(
    html,
    /role="tab" aria-selected="false" aria-controls="cli-output" tabindex="-1" data-cmd="scan"/,
  );
  assert.ok(html.includes('id="json-toggle" type="button" class="btn-secondary mono" aria-pressed="false"'));
  assert.ok(html.includes("ArrowRight"));
  assert.ok(html.includes("ArrowLeft"));
  assert.ok(html.includes("setAttribute('aria-selected'"));
  assert.ok(html.includes("setAttribute('aria-pressed'"));

  // Live regions on dynamic panes and alert switching on flagged scan banner
  assert.match(html, /id="doctor-badge"[^>]*role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(html, /id="scan-banner"[^>]*role="status" aria-live="polite" aria-atomic="true"/);
  assert.ok(html.includes("banner.setAttribute('role', 'alert')"));
  assert.match(html, /id="cli-output"[^>]*role="status" aria-live="polite"/);
  assert.match(html, /id="mcp-res"[^>]*role="status" aria-live="polite"/);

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
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
