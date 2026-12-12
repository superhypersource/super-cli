import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { handleMcpMessage, startMcpStdioServer, validateToolArguments } from "../src/mcp/server.ts";

function makeContext(cwd = resolve(import.meta.dirname, "..")) {
  return {
    cwd,
    backend: createRuntimeBackend(),
  };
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

test("MCP tools/call validates arguments against inputSchema and returns -32602 without executing", async () => {
  let backendCalled = false;
  const baseBackend = createRuntimeBackend();
  const ctx = {
    cwd: resolve(import.meta.dirname, ".."),
    backend: {
      id: baseBackend.id,
      getInfo(cwd: string) {
        backendCalled = true;
        return baseBackend.getInfo(cwd);
      },
      scanSecrets(targetDir: string) {
        backendCalled = true;
        return baseBackend.scanSecrets(targetDir);
      },
    },
  };

  // Unknown property rejected (additionalProperties: false)
  const unknownPropRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "super_status", arguments: { unexpected: true } },
    },
    ctx,
  );
  assert.ok(unknownPropRes && unknownPropRes.error);
  assert.equal(unknownPropRes.id, 10);
  assert.equal(unknownPropRes.error.code, -32602);
  assert.ok(unknownPropRes.error.message.includes("Unknown argument"));
  assert.equal(backendCalled, false);

  // Wrong argument type rejected
  const wrongTypeRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "super_mesh", arguments: { strict: "yes" } },
    },
    ctx,
  );
  assert.ok(wrongTypeRes && wrongTypeRes.error);
  assert.equal(wrongTypeRes.id, 11);
  assert.equal(wrongTypeRes.error.code, -32602);
  assert.ok(wrongTypeRes.error.message.includes("expected boolean"));
  assert.equal(backendCalled, false);

  // Non-object arguments rejected
  const arrayArgsRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "super_secret_scan", arguments: ["not-an-object"] },
    },
    ctx,
  );
  assert.ok(arrayArgsRes && arrayArgsRes.error);
  assert.equal(arrayArgsRes.id, 12);
  assert.equal(arrayArgsRes.error.code, -32602);
  assert.equal(backendCalled, false);

  // Required property check via validateToolArguments
  const missingReq = validateToolArguments(
    {
      type: "object",
      properties: { target: { type: "string", description: "target" } },
      required: ["target"],
      additionalProperties: false,
    },
    {},
  );
  assert.equal(missingReq.ok, false);
  if (!missingReq.ok) {
    assert.ok(missingReq.error.includes("Missing required argument: target"));
  }
});

test("MCP stdio server returns -32700 for invalid JSON and -32603 with request ID for runtime errors", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => chunks.push(chunk));

  const baseBackend = createRuntimeBackend();
  const throwingCtx = {
    cwd: resolve(import.meta.dirname, ".."),
    backend: {
      id: baseBackend.id,
      getInfo() {
        throw new Error("Simulated runtime explosion");
      },
      scanSecrets(targetDir: string) {
        return baseBackend.scanSecrets(targetDir);
      },
    },
  };

  const serverPromise = startMcpStdioServer(throwingCtx, { input, output });

  input.write("{not valid json\n");
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: "req-42",
      method: "tools/call",
      params: { name: "super_status", arguments: {} },
    })}\n`,
  );
  input.end();

  await serverPromise;

  const lines = chunks.join("").trim().split("\n").map((l) => JSON.parse(l) as {
    jsonrpc: string;
    id: string | number | null;
    error?: { code: number; message: string };
  });

  assert.equal(lines.length, 2);

  assert.equal(lines[0].id, null);
  assert.equal(lines[0].error?.code, -32700);
  assert.equal(lines[0].error?.message, "Parse error");

  assert.equal(lines[1].id, "req-42");
  assert.equal(lines[1].error?.code, -32603);
  assert.ok(lines[1].error?.message.includes("Simulated runtime explosion"));
});
