import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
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

    const badForgeRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tool: "super_forge",
        arguments: { sector: "retail", query: "--unknown-flag-marker", execute: true },
      }),
    });
    assert.equal(badForgeRes.status, 400);
    const badForgePayload = (await badForgeRes.json()) as { ok: boolean; error: string };
    assert.equal(badForgePayload.ok, false);
    assert.match(badForgePayload.error, /Invalid forge search query/);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
