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

    // Malformed JSON returns HTTP 400 with -32700 Parse error
    const parseErrRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not valid json",
    });
    assert.equal(parseErrRes.status, 400);
    const parseErrPayload = (await parseErrRes.json()) as {
      id: unknown;
      error: { code: number };
    };
    assert.equal(parseErrPayload.id, null);
    assert.equal(parseErrPayload.error.code, -32700);

    // Invalid tool arguments preserve request id and never return -32700
    const invalidArgsRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "req-invalid-1",
        method: "tools/call",
        params: { name: "super_forge", arguments: { sector: "unknown-sector" } },
      }),
    });
    assert.equal(invalidArgsRes.status, 200);
    const invalidArgsPayload = (await invalidArgsRes.json()) as {
      id: string;
      error: { code: number };
    };
    assert.equal(invalidArgsPayload.id, "req-invalid-1");
    assert.equal(invalidArgsPayload.error.code, -32602);

    // Missing path error preserves request id and never returns -32700
    const missingPathRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "super_secret_scan",
          arguments: { path: "/nonexistent-super-cli-path-xyz" },
        },
      }),
    });
    assert.equal(missingPathRes.status, 200);
    const missingPathPayload = (await missingPathRes.json()) as {
      id: number;
      result?: { isError: boolean };
      error?: { code: number };
    };
    assert.equal(missingPathPayload.id, 99);
    assert.notEqual(missingPathPayload.error?.code, -32700);
    assert.equal(missingPathPayload.result?.isError, true);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
