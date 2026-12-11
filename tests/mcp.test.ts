import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { handleMcpMessage } from "../src/mcp/server.ts";

function makeContext() {
  return {
    cwd: resolve(import.meta.dirname, ".."),
    backend: createRuntimeBackend(),
  };
}

test("MCP initialize returns capabilities and serverInfo", async () => {
  const res = await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "initialize" },
    makeContext(),
  );

  assert.ok(res && "result" in res);
  const result = res.result as { serverInfo: { name: string } };
  assert.equal(result.serverInfo.name, "super-cli");
});

test("MCP notifications return null", async () => {
  const res = await handleMcpMessage(
    { jsonrpc: "2.0", method: "notifications/initialized" },
    makeContext(),
  );
  assert.equal(res, null);
});

test("MCP tools/list and tools/call execute super_doctor", async () => {
  const ctx = makeContext();
  const listRes = await handleMcpMessage(
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ctx,
  );
  assert.ok(listRes && listRes.result);
  const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
  assert.ok(tools.some((t) => t.name === "super_doctor"));

  const callRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "super_doctor", arguments: {} },
    },
    ctx,
  );
  assert.ok(callRes && callRes.result);
  const callData = callRes.result as { isError: boolean; content: Array<{ text: string }> };
  assert.equal(callData.isError, false);
  const parsed = JSON.parse(callData.content[0].text);
  assert.equal(parsed.ok, true);
});

test("MCP tools/call executes super_mesh across super-oss org nodes", async () => {
  const ctx = makeContext();
  const callRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "super_mesh", arguments: {} },
    },
    ctx,
  );
  assert.ok(callRes && callRes.result);
  const callData = callRes.result as { isError: boolean; content: Array<{ text: string }> };
  const parsed = JSON.parse(callData.content[0].text) as {
    ok: boolean;
    data: { nodeCount: number; nodes: Array<{ name: string; mcpReady: boolean }> };
  };
  assert.equal(parsed.ok, true);
  assert.ok(parsed.data.nodes.some((n) => n.name === "super-cli" && n.mcpReady));
  assert.ok(parsed.data.nodes.some((n) => n.name === "devstack-box" && n.mcpReady));
});

test("MCP resources/read returns super://runtime", async () => {
  const res = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: "super://runtime" },
    },
    makeContext(),
  );
  assert.ok(res && res.result);
  const result = res.result as { contents: Array<{ uri: string; text: string }> };
  assert.equal(result.contents[0].uri, "super://runtime");
  assert.equal(JSON.parse(result.contents[0].text).backend, "phase1-ts");
});
