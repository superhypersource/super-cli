import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { runMcpContractConformance } from "../src/mcp/conformance.ts";
import { resolveNodeServerSpec } from "../src/mcp/orchestrator.ts";
import { handleMcpMessage, startMcpStdioServer } from "../src/mcp/server.ts";

async function exists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

test("super-cli MCP server declares logging capability, emits notifications/progress, and handles notifications/cancelled", async () => {
  const ctx = {
    cwd: resolve(import.meta.dirname, ".."),
    backend: createRuntimeBackend(),
  };

  const initRes = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" }, ctx);
  assert.ok(initRes && initRes.result);
  const initResult = initRes.result as {
    protocolVersion: string;
    capabilities: { tools?: unknown; logging?: unknown };
  };
  assert.equal(initResult.protocolVersion, "2025-03-26");
  assert.ok(initResult.capabilities.tools);
  assert.ok(initResult.capabilities.logging);

  const notifications: Array<Record<string, unknown>> = [];
  const callRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "super_status",
        arguments: {},
        _meta: { progressToken: "status-tok-1" },
      },
    },
    ctx,
    { sendNotification: (frame) => notifications.push(frame) },
  );
  assert.ok(callRes && callRes.result);
  assert.ok(
    notifications.some(
      (n) =>
        n.method === "notifications/progress" &&
        (n.params as { progressToken?: unknown })?.progressToken === "status-tok-1",
    ),
    "Expected notifications/progress frames for progressToken",
  );

  // Verify non-blocking stdio cancellation via PassThrough streams
  const input = new PassThrough();
  const output = new PassThrough();
  let rawOut = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    rawOut += chunk;
  });

  let markStarted!: () => void;
  const started = new Promise<void>((resolveStart) => {
    markStarted = resolveStart;
  });

  const slowCtx = {
    cwd: resolve(import.meta.dirname, ".."),
    backend: {
      ...createRuntimeBackend(),
      scanSecrets: async () => {
        markStarted();
        await new Promise((r) => setTimeout(r, 200));
        return {
          targetDir: ".",
          backend: "phase1-ts" as const,
          filesScanned: 0,
          findings: [],
          passed: true,
          limits: { maxDepth: 16, maxFiles: 5000, maxFileBytes: 1024 * 1024 },
          truncated: false,
          skippedFiles: 0,
          skippedByReason: {
            maxDepth: 0,
            maxFiles: 0,
            maxFileBytes: 0,
            symlinkLoop: 0,
            unreadable: 0,
          },
        };
      },
    },
  };

  const serverDone = startMcpStdioServer(slowCtx, { input, output });
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 55,
      method: "tools/call",
      params: { name: "super_secret_scan", arguments: {} },
    })}\n`,
  );
  await started;
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 55, reason: "test_cancel" },
    })}\n`,
  );
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 56, method: "ping" })}\n`);
  input.end();

  await serverDone;

  const frames = rawOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id?: unknown; result?: unknown });

  assert.equal(frames.find((f) => f.id === 55), undefined, "Cancelled request must not emit a response");
  assert.deepEqual(frames.find((f) => f.id === 56)?.result, {});
});

test("shared MCP 2025-03-26 conformance suite validates super-cli and all available sibling repos", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  const targets: Array<{
    node: string;
    dir: string;
    required: boolean;
    progressToolCall?: { name: string; arguments?: Record<string, unknown> };
  }> = [
    {
      node: "super-cli",
      dir: superCliRoot,
      required: true,
      progressToolCall: { name: "super_status", arguments: {} },
    },
    {
      node: "devstack-box",
      dir: resolve(orgRoot, "devstack-box"),
      required: false,
      progressToolCall: {
        name: "devstack_plan_idea",
        arguments: { idea: "Simple blog with Postgres" },
      },
    },
    {
      node: "hypergit",
      dir: resolve(orgRoot, "hypergit"),
      required: false,
      progressToolCall: {
        name: "hypergit_inspect_repo",
        arguments: { demo: true },
      },
    },
    {
      node: "repostitch",
      dir: resolve(orgRoot, "repostitch"),
      required: false,
    },
  ];

  for (const target of targets) {
    const present = await exists(target.dir);
    if (!present && !target.required) {
      continue;
    }

    const spec = await resolveNodeServerSpec(target.node, target.dir);
    if (!spec && !target.required) {
      continue;
    }
    assert.ok(spec, `Expected runnable MCP server spec for ${target.node} in ${target.dir}`);

    const report = await runMcpContractConformance(spec, {
      serverName: target.node,
      progressToolCall: target.progressToolCall,
    });

    const failedChecks = report.checks.filter((c) => !c.ok);
    assert.equal(
      report.ok,
      true,
      `Conformance failed for ${target.node}: ${JSON.stringify(failedChecks, null, 2)}`,
    );
    assert.equal(report.protocolVersion, "2025-03-26");
    assert.ok(report.tools.length > 0);
  }
});
