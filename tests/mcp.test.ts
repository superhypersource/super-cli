import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

async function runStdioSession(lines: string[]): Promise<{
  exitCode: number | null;
  responses: Array<Record<string, unknown>>;
  stderr: string;
}> {
  const repoRoot = resolve(import.meta.dirname, "..");
  const child = spawn(process.execPath, [resolve(repoRoot, "src/cli.ts"), "mcp"], {
    cwd: repoRoot,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  for (const line of lines) {
    child.stdin.write(`${line}\n`);
  }
  child.stdin.end();

  const exitCode = await new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolveExit(code));
  });

  const responses = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

  return { exitCode, responses, stderr };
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

test("MCP stdio conformance: initialize, ping, malformed frames, invalid args, missing path, unknown tool, and ordering", async () => {
  const { exitCode, responses, stderr } = await runStdioSession([
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "conformance-client", version: "1.0.0" },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    "{broken-json",
    "null",
    JSON.stringify({
      jsonrpc: "2.0",
      id: "err-unknown-tool",
      method: "tools/call",
      params: { name: "super_nonexistent", arguments: {} },
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: "err-bad-args",
      method: "tools/call",
      params: { name: "super_status", arguments: { unexpected: true } },
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: "err-missing-path",
      method: "tools/call",
      params: {
        name: "super_secret_scan",
        arguments: { path: "/nonexistent-super-cli-stdio-path" },
      },
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "super_doctor", arguments: {} },
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "super_status", arguments: {} },
    }),
  ]);

  assert.equal(exitCode, 0, `stderr: ${stderr}`);
  assert.equal(responses.length, 9);

  // 1. initialize
  assert.equal(responses[0].id, 1);
  assert.equal(
    (responses[0].result as { serverInfo: { name: string } }).serverInfo.name,
    "super-cli",
  );

  // 2. ping
  assert.equal(responses[1].id, 2);
  assert.deepEqual(responses[1].result, {});

  // 3. malformed JSON -> -32700
  assert.equal(responses[2].id, null);
  assert.equal((responses[2].error as { code: number }).code, -32700);

  // 4. null JSON -> -32600
  assert.equal(responses[3].id, null);
  assert.equal((responses[3].error as { code: number }).code, -32600);

  // 5. unknown tool -> preserves id, -32602
  assert.equal(responses[4].id, "err-unknown-tool");
  assert.equal((responses[4].error as { code: number }).code, -32602);

  // 6. invalid arguments (additionalProperties: false) -> preserves id, -32602
  assert.equal(responses[5].id, "err-bad-args");
  assert.equal((responses[5].error as { code: number }).code, -32602);

  // 7. missing path -> preserves id, never -32700, returns MCP tool error
  assert.equal(responses[6].id, "err-missing-path");
  assert.equal(responses[6].error, undefined);
  assert.equal((responses[6].result as { isError: boolean }).isError, true);

  // 8 & 9. concurrent lines execute strictly in order
  assert.equal(responses[7].id, 10);
  assert.equal((responses[7].result as { isError: boolean }).isError, false);
  assert.equal(responses[8].id, 11);
  assert.equal((responses[8].result as { isError: boolean }).isError, false);
});
