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

    // Nonexistent path returns HTTP 400 error on /api/run and isError: true on /api/mcp
    const badScanRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "super_secret_scan", arguments: { path: "/nonexistent/path/does-not-exist" } }),
    });
    assert.equal(badScanRes.status, 400);
    const badScanPayload = (await badScanRes.json()) as { ok: boolean; error: string };
    assert.equal(badScanPayload.ok, false);
    assert.match(badScanPayload.error, /Directory not found/);

    const badDoctorRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "super_doctor", arguments: { path: "/nonexistent/path/does-not-exist" } }),
    });
    assert.equal(badDoctorRes.status, 400);
    const badDoctorPayload = (await badDoctorRes.json()) as { ok: boolean; error: string };
    assert.equal(badDoctorPayload.ok, false);
    assert.match(badDoctorPayload.error, /Directory not found/);

    const badMcpRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "super_secret_scan", arguments: { path: "/nonexistent/path/does-not-exist" } },
      }),
    });
    assert.equal(badMcpRes.status, 200);
    const badMcpPayload = (await badMcpRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    assert.equal(badMcpPayload.id, 8);
    assert.equal(badMcpPayload.result.isError, true);
    assert.match(badMcpPayload.result.content[0].text, /Directory not found/);

    // Verify dashboard HTML gates demo fallback behind ?demo=1 and includes recovery UI hooks
    assert.ok(html.includes("get('demo') === '1'"));
    assert.ok(html.includes("Press Enter to run"));
    assert.ok(html.includes("Reset Path"));
    assert.ok(html.includes("Retry"));
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
