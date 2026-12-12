import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { handleMcpMessage, MCP_PROTOCOL_VERSION } from "../src/mcp/server.ts";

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

test("MCP stdio server processes lines sequentially and handles parse errors (-32700)", async () => {
  const cliPath = resolve(import.meta.dirname, "..", "src", "cli.ts");
  const child = spawn(process.execPath, [cliPath, "mcp"], {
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

  const frames = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    "{not-valid-json",
    "null",
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "unknown/method" }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "super_doctor", arguments: {} },
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "super_status", arguments: {} },
    }),
  ];

  for (const line of frames) {
    child.stdin.write(`${line}\n`);
  }
  child.stdin.end();

  const exitCode = await new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolveExit(code));
  });

  assert.equal(exitCode, 0, `stderr: ${stderr}`);
  const responses = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id: unknown; result?: Record<string, unknown>; error?: { code: number } });

  assert.equal(responses.length, 7);
  assert.equal(responses[0].id, 1);
  assert.equal(responses[0].result?.protocolVersion, "2025-03-26");
  assert.equal(responses[1].id, 2);
  assert.deepEqual(responses[1].result, {});
  assert.equal(responses[2].id, null);
  assert.equal(responses[2].error?.code, -32700);
  assert.equal(responses[3].id, null);
  assert.equal(responses[3].error?.code, -32600);
  assert.equal(responses[4].id, 3);
  assert.equal(responses[4].error?.code, -32601);
  assert.equal(responses[5].id, 4);
  assert.equal(responses[6].id, 5);
});

test("MCP tools/call rejects unknown properties, wrong argument types, and non-object arguments with -32602", async () => {
  const ctx = makeContext();

  const unknownFieldRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 101,
      method: "tools/call",
      params: { name: "super_status", arguments: { unexpected: true } },
    },
    ctx,
  );
  assert.equal(unknownFieldRes?.error?.code, -32602);
  assert.match(unknownFieldRes?.error?.message ?? "", /unknown property "unexpected"/);

  const wrongTypeRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 102,
      method: "tools/call",
      params: { name: "super_mesh", arguments: { strict: "yes" } },
    },
    ctx,
  );
  assert.equal(wrongTypeRes?.error?.code, -32602);
  assert.match(wrongTypeRes?.error?.message ?? "", /property "strict" must be of type boolean/);

  const nonObjectRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 103,
      method: "tools/call",
      params: { name: "super_doctor", arguments: ["not-an-object"] },
    },
    ctx,
  );
  assert.equal(nonObjectRes?.error?.code, -32602);

  // super_forge with execute: true and no confirmToken must fail without running gh/node
  let runnerCalled = false;
  const unconfirmedForgeRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 104,
      method: "tools/call",
      params: { name: "super_forge", arguments: { sector: "retail", execute: true } },
    },
    {
      ...ctx,
      commandRunner: async () => {
        runnerCalled = true;
        return { stdout: "[]", stderr: "" };
      },
    },
  );
  assert.equal(runnerCalled, false);
  const forgeResult = unconfirmedForgeRes?.result as {
    isError: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(forgeResult.isError, true);
  const parsedForge = JSON.parse(forgeResult.content[0].text) as {
    ok: boolean;
    data: { errorCode: string };
  };
  assert.equal(parsedForge.ok, false);
  assert.equal(parsedForge.data.errorCode, "APPROVAL_REQUIRED");
});
