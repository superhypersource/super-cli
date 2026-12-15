import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import {
  handleMcpMessage,
  MCP_PROTOCOL_VERSION,
  shouldEmitLog,
  startMcpStdioServer,
  type McpLogLevelState,
} from "../src/mcp/server.ts";

function makeContext(cwd = resolve(import.meta.dirname, "..")) {
  return {
    cwd,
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

async function seedRepoFixture(
  repoDir: string,
  options: { mcpEntry?: string; manifesto?: boolean } = {},
) {
  await mkdir(repoDir, { recursive: true });
  if (options.manifesto !== false) {
    await Promise.all([
      writeFile(join(repoDir, "AGENTS.md"), "# Agents\n", "utf8"),
      writeFile(join(repoDir, "LICENSE"), "MIT\n", "utf8"),
      writeFile(join(repoDir, ".gitignore"), "node_modules/\n", "utf8"),
      mkdir(join(repoDir, "design"), { recursive: true }),
    ]);
  }
  if (options.mcpEntry) {
    const entryPath = join(repoDir, options.mcpEntry);
    await mkdir(dirname(entryPath), { recursive: true });
    await writeFile(entryPath, "export {};\n", "utf8");
  }
}

test("MCP initialize returns protocol 2025-03-26, capabilities, and serverInfo", async () => {
  const res = await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "initialize" },
    makeContext(),
  );

  assert.ok(res && "result" in res);
  const result = res.result as { protocolVersion: string; serverInfo: { name: string } };
  assert.equal(MCP_PROTOCOL_VERSION, "2025-03-26");
  assert.equal(result.protocolVersion, "2025-03-26");
  assert.equal(result.serverInfo.name, "super-cli");
});

test("MCP ping, notifications, invalid requests (-32600), and unknown methods (-32601)", async () => {
  const ctx = makeContext();

  const pingRes = await handleMcpMessage({ jsonrpc: "2.0", id: "ping-1", method: "ping" }, ctx);
  assert.deepEqual(pingRes, { jsonrpc: "2.0", id: "ping-1", result: {} });

  assert.equal(
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, ctx),
    null,
  );
  assert.equal(
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/custom" }, ctx),
    null,
  );

  const nonObject = await handleMcpMessage(null, ctx);
  assert.equal(nonObject?.error?.code, -32600);
  const arrayPayload = await handleMcpMessage([], ctx);
  assert.equal(arrayPayload?.error?.code, -32600);
  const badVersion = await handleMcpMessage({ jsonrpc: "1.0", id: 9, method: "ping" }, ctx);
  assert.equal(badVersion?.id, 9);
  assert.equal(badVersion?.error?.code, -32600);
  const missingMethod = await handleMcpMessage({ jsonrpc: "2.0", id: 10 }, ctx);
  assert.equal(missingMethod?.id, 10);
  assert.equal(missingMethod?.error?.code, -32600);

  const unknownMethod = await handleMcpMessage(
    { jsonrpc: "2.0", id: 11, method: "unknown/method" },
    ctx,
  );
  assert.equal(unknownMethod?.id, 11);
  assert.equal(unknownMethod?.error?.code, -32601);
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

test("MCP tools/call executes super_mesh across isolated multi-node org fixtures", async () => {
  const multiOrgDir = await mkdtemp(join(tmpdir(), "super-cli-mesh-multi-"));
  const partialOrgDir = await mkdtemp(join(tmpdir(), "super-cli-mesh-partial-"));
  try {
    await Promise.all([
      seedRepoFixture(join(multiOrgDir, "super-cli"), { mcpEntry: "src/mcp/server.ts" }),
      seedRepoFixture(join(multiOrgDir, "devstack-box"), { mcpEntry: "src/mcp.js" }),
    ]);

    const ctx = makeContext(join(multiOrgDir, "super-cli"));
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
      data: {
        mode: string;
        strict: boolean;
        nodeCount: number;
        nodes: Array<{ name: string; mcpReady: boolean }>;
      };
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.mode, "multi-node");
    assert.equal(parsed.data.strict, true);
    assert.ok(parsed.data.nodes.some((n) => n.name === "super-cli" && n.mcpReady));
    assert.ok(parsed.data.nodes.some((n) => n.name === "devstack-box" && n.mcpReady));

    // When sibling nodes are present but fewer than two are MCP-ready, strict multi-node validation fails.
    await Promise.all([
      seedRepoFixture(join(partialOrgDir, "super-cli"), { mcpEntry: "src/mcp/server.ts" }),
      seedRepoFixture(join(partialOrgDir, "repostitch")),
    ]);
    const partialRes = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "super_mesh", arguments: { path: partialOrgDir } },
      },
      makeContext(partialOrgDir),
    );
    assert.ok(partialRes && partialRes.result);
    const partialData = partialRes.result as { isError: boolean; content: Array<{ text: string }> };
    const partialParsed = JSON.parse(partialData.content[0].text) as {
      ok: boolean;
      data: { mode: string; strict: boolean; mcpReadyCount: number };
    };
    assert.equal(partialParsed.ok, false);
    assert.equal(partialParsed.data.mode, "multi-node");
    assert.equal(partialParsed.data.strict, true);
    assert.equal(partialParsed.data.mcpReadyCount, 1);
  } finally {
    await Promise.all([
      rm(multiOrgDir, { recursive: true, force: true }),
      rm(partialOrgDir, { recursive: true, force: true }),
    ]);
  }
});

test("MCP tools/call executes super_mesh in standalone mode and enforces strict when requested", async () => {
  const standaloneParent = await mkdtemp(join(tmpdir(), "super-cli-standalone-mesh-"));
  const standaloneDir = join(standaloneParent, "arbitrary-standalone-cli");
  try {
    await seedRepoFixture(standaloneDir, { mcpEntry: "src/mcp/server.ts" });
    const ctx = makeContext(standaloneDir);

    const standaloneRes = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "super_mesh", arguments: {} },
      },
      ctx,
    );
    assert.ok(standaloneRes && standaloneRes.result);
    const standaloneData = standaloneRes.result as { isError: boolean; content: Array<{ text: string }> };
    const standaloneParsed = JSON.parse(standaloneData.content[0].text) as {
      ok: boolean;
      data: { mode: string; strict: boolean; nodeCount: number; mcpReadyCount: number };
    };
    assert.equal(standaloneParsed.ok, true);
    assert.equal(standaloneParsed.data.mode, "standalone");
    assert.equal(standaloneParsed.data.strict, false);
    assert.equal(standaloneParsed.data.nodeCount, 1);
    assert.equal(standaloneParsed.data.mcpReadyCount, 1);

    const strictRes = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "super_mesh", arguments: { strict: true } },
      },
      ctx,
    );
    assert.ok(strictRes && strictRes.result);
    const strictData = strictRes.result as { isError: boolean; content: Array<{ text: string }> };
    const strictParsed = JSON.parse(strictData.content[0].text) as {
      ok: boolean;
      data: { mode: string; strict: boolean };
    };
    assert.equal(strictParsed.ok, false);
    assert.equal(strictParsed.data.strict, true);
  } finally {
    await rm(standaloneParent, { recursive: true, force: true });
  }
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
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "conformance-client", version: "1.0.0" },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    "{broken-json",
    "null",
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "unknown/method" }),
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
  assert.equal(responses.length, 10);

  // 1. initialize
  assert.equal(responses[0].id, 1);
  assert.equal(
    (responses[0].result as { protocolVersion: string }).protocolVersion,
    "2025-03-26",
  );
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

  // 5. unknown method -> -32601
  assert.equal(responses[4].id, 3);
  assert.equal((responses[4].error as { code: number }).code, -32601);

  // 6. unknown tool -> preserves id, -32602
  assert.equal(responses[5].id, "err-unknown-tool");
  assert.equal((responses[5].error as { code: number }).code, -32602);

  // 7. invalid arguments (additionalProperties: false) -> preserves id, -32602
  assert.equal(responses[6].id, "err-bad-args");
  assert.equal((responses[6].error as { code: number }).code, -32602);

  // 8. missing path -> preserves id, never -32700, returns MCP tool error
  assert.equal(responses[7].id, "err-missing-path");
  assert.equal(responses[7].error, undefined);
  assert.equal((responses[7].result as { isError: boolean }).isError, true);

  // 9 & 10. concurrent lines execute strictly in order
  assert.equal(responses[8].id, 10);
  assert.equal((responses[8].result as { isError: boolean }).isError, false);
  assert.equal(responses[9].id, 11);
  assert.equal((responses[9].result as { isError: boolean }).isError, false);
});

test("MCP logging/setLevel enforces RFC 5424 severity filtering over handleMcpMessage and stdio", async () => {
  assert.equal(shouldEmitLog("debug", "warning"), false);
  assert.equal(shouldEmitLog("info", "warning"), false);
  assert.equal(shouldEmitLog("notice", "warning"), false);
  assert.equal(shouldEmitLog("warning", "warning"), true);
  assert.equal(shouldEmitLog("error", "warning"), true);
  assert.equal(shouldEmitLog("critical", "warning"), true);

  const repoRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(repoRoot, "..");
  const ctx = makeContext(repoRoot);
  const logLevelState: McpLogLevelState = { level: "debug" };

  // Set level to warning via handleMcpMessage with shared state
  const setLevelRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: "lvl-1",
      method: "logging/setLevel",
      params: { level: "warning" },
    },
    ctx,
    { logLevelState },
  );
  assert.deepEqual(setLevelRes, { jsonrpc: "2.0", id: "lvl-1", result: {} });
  assert.equal(logLevelState.level, "warning");

  // Run super_mesh_run with a cycle so orchestrator emits info (mesh_hop_dispatch) and warning (mesh_cycle_detected)
  const filteredNotifs: Array<Record<string, unknown>> = [];
  const meshCall = {
    jsonrpc: "2.0",
    id: "mesh-1",
    method: "tools/call",
    params: {
      name: "super_mesh_run",
      arguments: {
        path: orgRoot,
        steps: [
          { node: "super-cli", tool: "super_status", arguments: {} },
          { node: "super-cli", tool: "super_status", arguments: {} },
        ],
      },
      _meta: { progressToken: "tok-warn" },
    },
  };
  await handleMcpMessage(meshCall, ctx, {
    logLevelState,
    sendNotification: (frame) => filteredNotifs.push(frame),
  });

  const filteredLogs = filteredNotifs.filter((n) => n.method === "notifications/message");
  assert.ok(
    filteredLogs.every((n) => {
      const lvl = (n.params as { level?: string })?.level;
      return lvl !== "debug" && lvl !== "info" && lvl !== "notice";
    }),
    "Expected debug/info/notice notifications to be suppressed at warning level",
  );
  assert.ok(
    filteredLogs.some((n) => (n.params as { level?: string })?.level === "warning"),
    "Expected warning notification to be delivered at warning level",
  );

  // Verify stdio transport persists logging/setLevel across requests in the same session
  const input = new PassThrough();
  const output = new PassThrough();
  let rawOut = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    rawOut += chunk;
  });

  const serverDone = startMcpStdioServer(ctx, { input, output });
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "logging/setLevel",
      params: { level: "warning" },
    })}\n`,
  );
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "super_mesh_run",
        arguments: {
          path: orgRoot,
          steps: [
            { node: "super-cli", tool: "super_status", arguments: {} },
            { node: "nonexistent-mesh-node", tool: "super_status", arguments: {} },
          ],
        },
      },
    })}\n`,
  );
  input.end();
  await serverDone;

  const stdioFrames = rawOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id?: unknown; method?: string; params?: { level?: string } });

  const stdioLogs = stdioFrames.filter((f) => f.method === "notifications/message");
  assert.ok(
    stdioLogs.every((f) => f.params?.level !== "debug" && f.params?.level !== "info"),
    "Expected stdio server to suppress debug/info logs after logging/setLevel warning",
  );
  assert.ok(
    stdioLogs.some((f) => f.params?.level === "error"),
    "Expected stdio server to deliver error logs at warning level",
  );
});
