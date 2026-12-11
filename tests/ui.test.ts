import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { CORE_TOOLS } from "../src/core/tools.ts";
import { createUiServer } from "../src/ui/server.ts";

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
    assert.ok(html.includes('id="demo-mode-toggle"'), "Expected explicit Demo Mode toggle in HTML");
    assert.ok(html.includes('id="outage-banner"'), "Expected backend outage banner in HTML");
    assert.ok(!html.includes("MCP stdio: ready"), "Must not render static green MCP stdio: ready");
    assert.ok(
      html.includes(`${CORE_TOOLS.length}/${CORE_TOOLS.length} SYNCED`),
      `Expected ${CORE_TOOLS.length}/${CORE_TOOLS.length} SYNCED in Mission Control HTML`,
    );
    for (const tool of CORE_TOOLS) {
      assert.ok(
        html.includes(`data-cmd="${tool.cliCommand}"`),
        `Expected CLI button for "${tool.cliCommand}" in Mission Control HTML`,
      );
      assert.ok(
        html.includes(`<option value="${tool.name}">${tool.name}</option>`),
        `Expected MCP option for "${tool.name}" in Mission Control HTML`,
      );
    }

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

test("UI server /api/mcp separates -32700 parse errors (id: null) from -32603 handler errors (matching id)", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const baseBackend = createRuntimeBackend();
  const server = createUiServer({
    cwd: repoRoot,
    backend: {
      ...baseBackend,
      getInfo: () => {
        throw new Error("Simulated HTTP MCP tool crash");
      },
    },
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Invalid JSON -> 400 with -32700 and id: null
    const badJsonRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-valid-json",
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonPayload = (await badJsonRes.json()) as { id: unknown; error: { code: number } };
    assert.equal(badJsonPayload.id, null);
    assert.equal(badJsonPayload.error.code, -32700);

    // Valid JSON-RPC request that throws inside tool -> -32603 with preserved id
    const throwRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 777,
        method: "tools/call",
        params: { name: "super_status", arguments: {} },
      }),
    });
    const throwPayload = (await throwRes.json()) as {
      id: number;
      error: { code: number; message: string };
    };
    assert.equal(throwPayload.id, 777);
    assert.equal(throwPayload.error.code, -32603);
    assert.match(throwPayload.error.message, /Simulated HTTP MCP tool crash/);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
