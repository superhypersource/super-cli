import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { executeCoreTool } from "../src/core/tools.ts";
import {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_HOPS,
  DEFAULT_TIMEOUT_MS,
  resolveAndValidateBudgets,
  resolveNodeServerSpec,
  runMeshWorkflow,
  type MeshClientLike,
} from "../src/mcp/orchestrator.ts";
import type { McpToolCallOptions } from "../src/mcp/client.ts";

async function exists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function makeCtx(cwd = resolve(import.meta.dirname, "..")) {
  return {
    cwd,
    backend: createRuntimeBackend(),
  };
}

test("super_mesh refuses to mark repostitch mcpReady from bin/repostitch.mjs alone and distinguishes live probe readiness", async () => {
  const tempOrg = await mkdtemp(join(tmpdir(), "super-cli-mesh-probe-"));
  try {
    // Seed a repostitch dir with ONLY bin/repostitch.mjs (no bin/repostitch-mcp.mjs)
    const repostitchDir = join(tempOrg, "repostitch");
    await mkdir(join(repostitchDir, "bin"), { recursive: true });
    await writeFile(join(repostitchDir, "bin", "repostitch.mjs"), "// cli only\n", "utf8");

    // Seed a devstack-box dir with a broken stub src/mcp.js (file exists, but live probe must fail)
    const devstackDir = join(tempOrg, "devstack-box");
    await mkdir(join(devstackDir, "src"), { recursive: true });
    await writeFile(join(devstackDir, "src", "mcp.js"), "// stub only\n", "utf8");

    const fileOnly = await executeCoreTool("super_mesh", { path: tempOrg, probe: false }, makeCtx(tempOrg));
    const fileData = fileOnly.data as {
      nodes: Array<{ name: string; mcpReady: boolean; mcpEntryPresent?: boolean }>;
    };
    const rsFileNode = fileData.nodes.find((n) => n.name === "repostitch");
    const dsFileNode = fileData.nodes.find((n) => n.name === "devstack-box");
    assert.equal(rsFileNode?.mcpReady, false, "repostitch must not be mcpReady from bin/repostitch.mjs");
    assert.equal(rsFileNode?.mcpEntryPresent, false);
    assert.equal(dsFileNode?.mcpEntryPresent, true);

    const probed = await executeCoreTool("super_mesh", { path: tempOrg, probe: true }, makeCtx(tempOrg));
    const probedData = probed.data as {
      probed: boolean;
      nodes: Array<{ name: string; mcpReady: boolean; mcpEntryPresent?: boolean; mcpProbe?: { ok: boolean } }>;
    };
    assert.equal(probedData.probed, true);
    const dsProbedNode = probedData.nodes.find((n) => n.name === "devstack-box");
    assert.equal(dsProbedNode?.mcpEntryPresent, true);
    assert.equal(dsProbedNode?.mcpReady, false, "stub src/mcp.js must fail live stdio probe");
    assert.equal(dsProbedNode?.mcpProbe?.ok, false);
  } finally {
    await rm(tempOrg, { recursive: true, force: true });
  }
});

test("orchestrator enforces safe defaults and fails closed on non-positive or non-finite budgets", async () => {
  const defaults = resolveAndValidateBudgets();
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.equal(defaults.value.maxHops, DEFAULT_MAX_HOPS);
    assert.equal(defaults.value.maxDepth, DEFAULT_MAX_DEPTH);
    assert.equal(defaults.value.timeoutMs, DEFAULT_TIMEOUT_MS);
  }

  for (const invalid of [
    { maxHops: 0 },
    { maxHops: -2 },
    { maxDepth: 0 },
    { maxDepth: 1.5 },
    { timeoutMs: 0 },
    { timeoutMs: -100 },
    { timeoutMs: Number.POSITIVE_INFINITY },
    { timeoutMs: Number.NaN },
  ]) {
    const res = await runMeshWorkflow({
      orgRoot: resolve(import.meta.dirname, ".."),
      steps: [{ node: "super-cli", tool: "super_status" }],
      budgets: invalid,
    });
    assert.equal(res.ok, false);
    assert.equal(res.budgetCode, "INVALID_BUDGET");
  }
});

test("orchestrator stops on maxHops, maxDepth, cycle detection, and deadline exhaustion with partial trace", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  // 1. Cycle detection
  const cycleRes = await runMeshWorkflow({
    orgRoot,
    nodeDirs: { "super-cli": superCliRoot },
    steps: [
      { node: "super-cli", tool: "super_status" },
      { node: "super-cli", tool: "super_status" },
    ],
  });
  assert.equal(cycleRes.ok, false);
  assert.equal(cycleRes.budgetCode, "CYCLE_DETECTED");
  assert.equal(cycleRes.trace.length, 2);
  assert.equal(cycleRes.trace[0].status, "ok");
  assert.equal(cycleRes.trace[1].status, "blocked");

  // 2. Hop exhaustion
  const hopRes = await runMeshWorkflow({
    orgRoot,
    nodeDirs: { "super-cli": superCliRoot },
    budgets: { maxHops: 1 },
    steps: [
      { node: "super-cli", tool: "super_status" },
      { node: "super-cli", tool: "super_doctor" },
    ],
  });
  assert.equal(hopRes.ok, false);
  assert.equal(hopRes.budgetCode, "MAX_HOPS_EXCEEDED");
  assert.equal(hopRes.trace.length, 2);
  assert.equal(hopRes.trace[0].status, "ok");
  assert.equal(hopRes.trace[1].status, "blocked");

  // 3. Depth exhaustion
  const depthRes = await runMeshWorkflow({
    orgRoot,
    nodeDirs: { "super-cli": superCliRoot },
    budgets: { maxDepth: 2 },
    initialDepth: 3,
    steps: [{ node: "super-cli", tool: "super_status" }],
  });
  assert.equal(depthRes.ok, false);
  assert.equal(depthRes.budgetCode, "MAX_DEPTH_EXCEEDED");
  assert.equal(depthRes.trace.length, 0);

  // 4. Deadline exhaustion using deterministic clock
  let fakeNow = 1_000_000;
  const mockClient: MeshClientLike = {
    async initialize() {
      return { protocolVersion: "2025-03-26", capabilities: { tools: {}, logging: {} }, serverInfo: {} };
    },
    async ping() {},
    async listTools() {
      return [{ name: "super_status" }, { name: "super_doctor" }];
    },
    async callTool() {
      fakeNow += 500;
      return { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], isError: false } };
    },
    async close() {},
  };

  const deadlineRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      budgets: { timeoutMs: 300 },
      steps: [
        { node: "super-cli", tool: "super_status" },
        { node: "super-cli", tool: "super_doctor" },
      ],
    },
    {
      clientFactory: () => mockClient,
      now: () => fakeNow,
    },
  );
  assert.equal(deadlineRes.ok, false);
  assert.equal(deadlineRes.budgetCode, "DEADLINE_EXCEEDED");
  assert.equal(deadlineRes.trace.length, 2);
  assert.equal(deadlineRes.trace[1].status, "blocked");
});

test("orchestrator propagates AbortSignal cancellation to active child MCP calls", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const controller = new AbortController();
  let childAborted = false;

  const mockClient: MeshClientLike = {
    async initialize() {
      return { protocolVersion: "2025-03-26", capabilities: { tools: {}, logging: {} }, serverInfo: {} };
    },
    async ping() {},
    async listTools() {
      return [{ name: "super_status" }];
    },
    callTool(_name: string, _args?: Record<string, unknown>, options?: McpToolCallOptions) {
      return new Promise((_resolve, reject) => {
        const onAbort = () => {
          childAborted = true;
          const err = new Error("Child cancelled");
          err.name = "AbortError";
          reject(err);
        };
        if (options?.signal?.aborted) {
          onAbort();
          return;
        }
        options?.signal?.addEventListener("abort", onAbort, { once: true });
        setTimeout(() => controller.abort("user_cancelled"), 15);
      });
    },
    async close() {},
  };

  const res = await runMeshWorkflow(
    {
      orgRoot: resolve(superCliRoot, ".."),
      nodeDirs: { "super-cli": superCliRoot },
      steps: [{ node: "super-cli", tool: "super_status" }],
    },
    {
      signal: controller.signal,
      clientFactory: () => mockClient,
    },
  );

  assert.equal(res.ok, false);
  assert.equal(res.budgetCode, "CANCELLED");
  assert.equal(childAborted, true);
  assert.equal(res.trace.length, 1);
  assert.equal(res.trace[0].status, "cancelled");
});

test("orchestrator executes live multi-repo tool chain and super_mesh --probe verifies sibling nodes", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  const hasDevstack = await exists(resolve(orgRoot, "devstack-box", "bin", "devstack.js"));
  const hasHypergit = await exists(resolve(orgRoot, "hypergit", "dist-cli", "mcp", "server.js"));
  const hasRepostitch = await exists(resolve(orgRoot, "repostitch", "bin", "repostitch-mcp.mjs"));

  // Build dynamic multi-repo chain based on available sibling checkouts
  const steps: Array<{ node: string; tool: string; arguments?: Record<string, unknown> }> = [
    { node: "super-cli", tool: "super_status", arguments: {} },
  ];
  if (hasDevstack) {
    steps.push({
      node: "devstack-box",
      tool: "devstack_plan_idea",
      arguments: { idea: "AI clinic app with Postgres" },
    });
  }
  if (hasHypergit) {
    steps.push({
      node: "hypergit",
      tool: "hypergit_inspect_repo",
      arguments: { demo: true },
    });
  }
  if (hasRepostitch) {
    steps.push({
      node: "repostitch",
      tool: "repostitch_status",
      arguments: {},
    });
  }

  const runRes = await executeCoreTool(
    "super_mesh_run",
    {
      path: orgRoot,
      traceId: "trace-live-chain",
      steps,
    },
    makeCtx(superCliRoot),
  );

  assert.equal(runRes.ok, true, `Expected live multi-repo chain to succeed: ${runRes.summary}`);
  const payload = runRes.data as {
    traceId: string;
    hopCount: number;
    trace: Array<{ node: string; tool: string; status: string; progressEvents: unknown[] }>;
  };
  assert.equal(payload.traceId, "trace-live-chain");
  assert.equal(payload.hopCount, steps.length);
  assert.equal(payload.trace.length, steps.length);
  for (const span of payload.trace) {
    assert.equal(span.status, "ok");
    assert.ok(span.progressEvents.length > 0, `Expected progress events for ${span.node}:${span.tool}`);
  }

  // Also test live super_mesh probe across the workspace when all 4 product repos exist
  if (hasDevstack && hasHypergit && hasRepostitch) {
    const probeRes = await executeCoreTool(
      "super_mesh",
      { path: orgRoot, probe: true },
      makeCtx(superCliRoot),
    );
    assert.equal(probeRes.ok, true, `Expected live mesh probe to pass: ${probeRes.summary}`);
    const meshData = probeRes.data as {
      probed: boolean;
      mcpReadyCount: number;
      nodes: Array<{ name: string; mcpReady: boolean; mcpProbe?: { ok: boolean; protocolVersion?: string } }>;
    };
    assert.equal(meshData.probed, true);
    for (const expectedNode of ["super-cli", "devstack-box", "hypergit", "repostitch"]) {
      const node = meshData.nodes.find((n) => n.name === expectedNode);
      assert.ok(node, `Expected node ${expectedNode} in mesh report`);
      assert.equal(node.mcpReady, true, `Expected ${expectedNode} to pass live MCP probe`);
      assert.equal(node.mcpProbe?.protocolVersion, "2025-03-26");
    }
    // .github must NOT be marked mcpReady
    const dotGithub = meshData.nodes.find((n) => n.name === ".github");
    if (dotGithub) {
      assert.equal(dotGithub.mcpReady, false);
    }
  }
});

test("resolveNodeServerSpec supports configurable write mode for hypergit", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-hypergit-spec-"));
  try {
    const distDir = join(tempDir, "dist-cli", "mcp");
    await mkdir(distDir, { recursive: true });
    const serverJs = join(distDir, "server.js");
    await writeFile(serverJs, "// built stub\n", "utf8");

    const demoSpec = await resolveNodeServerSpec("hypergit", tempDir);
    assert.ok(demoSpec);
    assert.deepEqual(demoSpec.args, [serverJs, "--demo"]);

    const writeSpec = await resolveNodeServerSpec("hypergit", tempDir, {
      hypergitWriteMode: true,
    });
    assert.ok(writeSpec);
    assert.deepEqual(writeSpec.args, [serverJs]);

    const repoSpec = await resolveNodeServerSpec("hypergit", tempDir, {
      hypergitWriteMode: true,
      hypergitRepoPath: tempDir,
    });
    assert.ok(repoSpec);
    assert.deepEqual(repoSpec.args, [serverJs, "--repo", resolve(tempDir)]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("super_mesh_run enforces ctx.allowedBaseDir path containment", async () => {
  const allowedBase = await mkdtemp(join(tmpdir(), "super-cli-mesh-base-"));
  const outsideDir = await mkdtemp(join(tmpdir(), "super-cli-mesh-outside-"));
  try {
    const res = await executeCoreTool(
      "super_mesh_run",
      {
        path: outsideDir,
        steps: [{ node: "super-cli", tool: "super_status" }],
      },
      {
        cwd: allowedBase,
        allowedBaseDir: allowedBase,
        backend: createRuntimeBackend(),
      },
    );
    assert.equal(res.ok, false);
    assert.match(res.summary, /Validation error:/);
  } finally {
    await rm(allowedBase, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  }
});
