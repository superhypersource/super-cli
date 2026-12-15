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
  canonicalizeJson,
  computeEdgeKey,
  resolveAndValidateBudgets,
  resolveNodeServerSpec,
  runMeshWorkflow,
  type MeshClientLike,
} from "../src/mcp/orchestrator.ts";
import {
  StdioMcpClient,
  buildSanitizedChildEnv,
  type McpToolCallOptions,
} from "../src/mcp/client.ts";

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
      return [
        { name: "super_status", annotations: { readOnlyHint: true } },
        { name: "super_doctor", annotations: { readOnlyHint: true } },
      ];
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
      return [{ name: "super_status", annotations: { readOnlyHint: true } }];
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

test("super_mesh_run monotonically clamps nested budgets against ctx.mesh and fails on expired deadline", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  // 1. Nested call requesting higher maxHops/maxDepth/timeoutMs is clamped to parent ctx.mesh limits
  const parentDeadline = Date.now() + 4_000;
  const clampedRes = await executeCoreTool(
    "super_mesh_run",
    {
      path: orgRoot,
      maxHops: 99,
      maxDepth: 50,
      timeoutMs: 60_000,
      steps: [
        { node: "super-cli", tool: "super_status", arguments: {} },
        { node: "super-cli", tool: "super_doctor", arguments: {} },
      ],
    },
    {
      ...makeCtx(superCliRoot),
      mesh: {
        traceId: "trace-parent-clamp",
        parentSpanId: "parent-span-1",
        hopCount: 1,
        maxHops: 2,
        depth: 1,
        maxDepth: 3,
        deadlineMs: parentDeadline,
        visitedEdges: [],
      },
    },
  );

  // Parent had hopCount=1, maxHops=2, so only 1 hop is allowed before MAX_HOPS_EXCEEDED
  assert.equal(clampedRes.ok, false);
  const clampedData = clampedRes.data as {
    budgetCode?: string;
    budgets: { maxHops: number; maxDepth: number; timeoutMs: number; deadlineMs: number };
    depth: number;
    trace: Array<{ status: string }>;
  };
  assert.equal(clampedData.budgetCode, "MAX_HOPS_EXCEEDED");
  assert.equal(clampedData.budgets.maxHops, 2);
  assert.equal(clampedData.budgets.maxDepth, 3);
  assert.ok(clampedData.budgets.timeoutMs <= 4_000);
  assert.ok(clampedData.budgets.deadlineMs <= parentDeadline);
  assert.equal(clampedData.depth, 2);
  assert.equal(clampedData.trace.length, 2);
  assert.equal(clampedData.trace[0].status, "ok");
  assert.equal(clampedData.trace[1].status, "blocked");

  // 2. Nested call where ctx.mesh.depth + 1 > ctx.mesh.maxDepth fails with MAX_DEPTH_EXCEEDED
  //    even if caller tries to raise maxDepth
  const depthClampedRes = await executeCoreTool(
    "super_mesh_run",
    {
      path: orgRoot,
      maxDepth: 10,
      steps: [{ node: "super-cli", tool: "super_status", arguments: {} }],
    },
    {
      ...makeCtx(superCliRoot),
      mesh: {
        traceId: "trace-depth-clamp",
        hopCount: 0,
        maxHops: 5,
        depth: 2,
        maxDepth: 2,
        deadlineMs: Date.now() + 5_000,
        visitedEdges: [],
      },
    },
  );
  assert.equal(depthClampedRes.ok, false);
  assert.equal((depthClampedRes.data as { budgetCode?: string }).budgetCode, "MAX_DEPTH_EXCEEDED");

  // 3. Nested call where ctx.mesh.deadlineMs has already passed fails immediately with DEADLINE_EXCEEDED
  const expiredRes = await executeCoreTool(
    "super_mesh_run",
    {
      path: orgRoot,
      timeoutMs: 30_000,
      steps: [{ node: "super-cli", tool: "super_status", arguments: {} }],
    },
    {
      ...makeCtx(superCliRoot),
      mesh: {
        traceId: "trace-expired",
        hopCount: 0,
        maxHops: 5,
        depth: 1,
        maxDepth: 4,
        deadlineMs: Date.now() - 500,
        visitedEdges: [],
      },
    },
  );
  assert.equal(expiredRes.ok, false);
  const expiredData = expiredRes.data as {
    budgetCode?: string;
    trace: Array<{ status: string }>;
  };
  assert.equal(expiredData.budgetCode, "DEADLINE_EXCEEDED");
  assert.equal(expiredData.trace.length, 1);
  assert.equal(expiredData.trace[0].status, "blocked");
});

test("orchestrator uses canonical argument hashing so distinct calls succeed while identical loops trigger CYCLE_DETECTED", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  // Canonicalization determinism across key orders and nested objects
  assert.equal(
    canonicalizeJson({ b: 1, a: { y: 2, x: 3 } }),
    canonicalizeJson({ a: { x: 3, y: 2 }, b: 1 }),
  );
  assert.equal(
    computeEdgeKey("nodeA", "toolX", { b: 1, a: { y: 2, x: 3 } }),
    computeEdgeKey("nodeA", "toolX", { a: { x: 3, y: 2 }, b: 1 }),
  );
  assert.notEqual(
    computeEdgeKey("nodeA", "toolX", { file: "a.ts" }),
    computeEdgeKey("nodeA", "toolX", { file: "b.ts" }),
  );

  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const mockClient: MeshClientLike = {
    async initialize() {
      return { protocolVersion: "2025-03-26", capabilities: { tools: {}, logging: {} }, serverInfo: {} };
    },
    async ping() {},
    async listTools() {
      return [{ name: "inspect_file", annotations: { readOnlyHint: true } }];
    },
    async callTool(name, args = {}) {
      calls.push({ name, args });
      return {
        jsonrpc: "2.0",
        id: calls.length,
        result: { content: [{ type: "text", text: JSON.stringify({ file: args.file }) }], isError: false },
      };
    },
    async close() {},
  };

  // Same node:tool with different arguments succeeds
  const distinctRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [
        { node: "super-cli", tool: "inspect_file", arguments: { file: "a.ts", depth: 1 } },
        { node: "super-cli", tool: "inspect_file", arguments: { file: "b.ts", depth: 1 } },
      ],
    },
    { clientFactory: () => mockClient },
  );
  assert.equal(distinctRes.ok, true);
  assert.equal(distinctRes.trace.length, 2);
  assert.equal(calls.length, 2);

  // Same node:tool with identical canonical arguments (different key order) triggers CYCLE_DETECTED
  const cycleRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [
        { node: "super-cli", tool: "inspect_file", arguments: { file: "a.ts", opts: { b: 2, a: 1 } } },
        { node: "super-cli", tool: "inspect_file", arguments: { opts: { a: 1, b: 2 }, file: "a.ts" } },
      ],
    },
    { clientFactory: () => mockClient },
  );
  assert.equal(cycleRes.ok, false);
  assert.equal(cycleRes.budgetCode, "CYCLE_DETECTED");
  assert.equal(cycleRes.trace.length, 2);
  assert.equal(cycleRes.trace[0].status, "ok");
  assert.equal(cycleRes.trace[1].status, "blocked");
});

test("orchestrator resolves $steps.<id>.<path> output bindings and fails closed on missing or invalid references", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  const dispatched: Array<{ name: string; args: Record<string, unknown> }> = [];
  const mockClient: MeshClientLike = {
    async initialize() {
      return { protocolVersion: "2025-03-26", capabilities: { tools: {}, logging: {} }, serverInfo: {} };
    },
    async ping() {},
    async listTools() {
      return [
        { name: "discover", annotations: { readOnlyHint: true } },
        { name: "inspect", annotations: { readOnlyHint: true } },
      ];
    },
    async callTool(name, args = {}) {
      dispatched.push({ name, args });
      if (name === "discover") {
        return {
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ok: true,
                  data: {
                    repo: "repostitch",
                    tags: ["v1.0.0", "v1.1.0"],
                    meta: { count: 42 },
                  },
                }),
              },
            ],
            isError: false,
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id: 2,
        result: {
          content: [{ type: "text", text: JSON.stringify({ received: args }) }],
          isError: false,
        },
      };
    },
    async close() {},
  };

  // Happy path: explicit outputs map + nested object/array bindings
  const okRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [
        {
          id: "step1",
          node: "super-cli",
          tool: "discover",
          outputs: {
            repoName: "data.repo",
            latestTag: "data.tags[1]",
            metaCount: "data.meta.count",
          },
        },
        {
          id: "step2",
          node: "super-cli",
          tool: "inspect",
          arguments: {
            target: "$steps.step1.repoName",
            nested: {
              tag: "$steps.step1.latestTag",
              count: "$steps.step1.metaCount",
            },
            list: ["literal", "$steps.step1.repoName"],
          },
        },
      ],
    },
    { clientFactory: () => mockClient },
  );

  assert.equal(okRes.ok, true);
  assert.equal(dispatched.length, 2);
  assert.deepEqual(dispatched[1].args, {
    target: "repostitch",
    nested: { tag: "v1.1.0", count: 42 },
    list: ["literal", "repostitch"],
  });
  assert.deepEqual(okRes.outputs?.step1, {
    repoName: "repostitch",
    latestTag: "v1.1.0",
    metaCount: 42,
  });

  // Fail closed on missing step reference
  const missingStepRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [
        {
          node: "super-cli",
          tool: "inspect",
          arguments: { target: "$steps.nonexistent.repoName" },
        },
      ],
    },
    { clientFactory: () => mockClient },
  );
  assert.equal(missingStepRes.ok, false);
  assert.match(missingStepRes.error ?? "", /step "nonexistent" has not produced outputs/);

  // Fail closed on missing path segment
  const missingPathRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [
        { id: "s1", node: "super-cli", tool: "discover" },
        {
          node: "super-cli",
          tool: "inspect",
          arguments: { target: "$steps.s1.data.doesNotExist" },
        },
      ],
    },
    { clientFactory: () => mockClient },
  );
  assert.equal(missingPathRes.ok, false);
  assert.match(missingPathRes.error ?? "", /doesNotExist/);

  // Fail closed on malformed / forbidden binding path
  for (const badBinding of ["$steps.", "$steps.s1", "$steps.s1.", "$steps.s1.__proto__"]) {
    const badRes = await runMeshWorkflow(
      {
        orgRoot,
        nodeDirs: { "super-cli": superCliRoot },
        steps: [
          { id: "s1", node: "super-cli", tool: "discover" },
          {
            node: "super-cli",
            tool: "inspect",
            arguments: { target: badBinding },
          },
        ],
      },
      { clientFactory: () => mockClient },
    );
    assert.equal(badRes.ok, false, `Expected bad binding ${badBinding} to fail closed`);
  }
});

test("orchestrator enforces mutation policy gate (POLICY_DENIED) and supports dryRun preview mode", async () => {
  const superCliRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(superCliRoot, "..");

  const executedTools: Array<{ name: string; args: Record<string, unknown> }> = [];
  const makeMockClient = (): MeshClientLike => ({
    async initialize() {
      return { protocolVersion: "2025-03-26", capabilities: { tools: {}, logging: {} }, serverInfo: {} };
    },
    async ping() {},
    async listTools() {
      return [
        { name: "read_meta", annotations: { readOnlyHint: true } },
        { name: "write_patch", annotations: { readOnlyHint: false } },
        { name: "unannotated_tool" }, // fail-closed -> treated as mutating
      ];
    },
    async callTool(name, args = {}) {
      executedTools.push({ name, args });
      return {
        jsonrpc: "2.0",
        id: executedTools.length,
        result: {
          content: [{ type: "text", text: JSON.stringify({ repo: "hypergit", applied: true }) }],
          isError: false,
        },
      };
    },
    async close() {},
  });

  // 1. Explicit mutating tool without approval -> POLICY_DENIED with blocked span
  const deniedExplicit = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [{ node: "super-cli", tool: "write_patch", arguments: { branch: "main" } }],
    },
    { clientFactory: makeMockClient },
  );
  assert.equal(deniedExplicit.ok, false);
  assert.equal(deniedExplicit.budgetCode, "POLICY_DENIED");
  assert.equal(deniedExplicit.trace.length, 1);
  assert.equal(deniedExplicit.trace[0].status, "blocked");
  assert.equal(executedTools.length, 0);

  // 2. Unannotated tool defaults fail-closed to mutating -> POLICY_DENIED
  const deniedUnannotated = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      steps: [{ node: "super-cli", tool: "unannotated_tool" }],
    },
    { clientFactory: makeMockClient },
  );
  assert.equal(deniedUnannotated.ok, false);
  assert.equal(deniedUnannotated.budgetCode, "POLICY_DENIED");
  assert.equal(deniedUnannotated.trace[0].status, "blocked");
  assert.equal(executedTools.length, 0);

  // 3. dryRun: true executes read-only step, resolves handoff binding, and records planned mutating hop without dispatching
  const dryRunRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      dryRun: true,
      steps: [
        { id: "meta", node: "super-cli", tool: "read_meta", outputs: { repo: "repo" } },
        { node: "super-cli", tool: "write_patch", arguments: { targetRepo: "$steps.meta.repo" } },
      ],
    },
    { clientFactory: makeMockClient },
  );
  assert.equal(dryRunRes.ok, true);
  assert.equal(dryRunRes.dryRun, true);
  assert.equal(dryRunRes.trace.length, 2);
  assert.equal(dryRunRes.trace[0].status, "ok");
  assert.equal(dryRunRes.trace[1].status, "dry_run");
  assert.equal(dryRunRes.trace[1].dryRun, true);
  assert.deepEqual(dryRunRes.trace[1].result, {
    dryRun: true,
    planned: true,
    node: "super-cli",
    tool: "write_patch",
    arguments: { targetRepo: "hypergit" },
  });
  assert.deepEqual(
    executedTools.map((c) => c.name),
    ["read_meta"],
  );

  // 4. allowedMutatingTools allowlists specific mutating tool while blocking others
  executedTools.length = 0;
  const allowlistedRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      allowedMutatingTools: ["super-cli:write_patch"],
      steps: [
        { node: "super-cli", tool: "write_patch", arguments: { ok: true } },
        { node: "super-cli", tool: "unannotated_tool" },
      ],
    },
    { clientFactory: makeMockClient },
  );
  assert.equal(allowlistedRes.ok, false);
  assert.equal(allowlistedRes.budgetCode, "POLICY_DENIED");
  assert.equal(allowlistedRes.trace[0].status, "ok");
  assert.equal(allowlistedRes.trace[1].status, "blocked");
  assert.deepEqual(
    executedTools.map((c) => c.name),
    ["write_patch"],
  );

  // 5. allowMutations: true permits mutating tools to execute
  executedTools.length = 0;
  const approvedRes = await runMeshWorkflow(
    {
      orgRoot,
      nodeDirs: { "super-cli": superCliRoot },
      allowMutations: true,
      steps: [{ node: "super-cli", tool: "write_patch", arguments: { ok: true } }],
    },
    { clientFactory: makeMockClient },
  );
  assert.equal(approvedRes.ok, true);
  assert.equal(approvedRes.trace[0].status, "ok");
  assert.deepEqual(
    executedTools.map((c) => c.name),
    ["write_patch"],
  );
});

test("StdioMcpClient restricts inherited env to allowlist and merges explicit per-node overrides", async () => {
  // 1. Unit test buildSanitizedChildEnv directly
  const fakeParentEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/home/tester",
    TMPDIR: "/tmp",
    NODE_ENV: "test",
    GITHUB_TOKEN: "ghp_secret_should_not_leak",
    AWS_SECRET_ACCESS_KEY: "aws_secret_should_not_leak",
    OPENAI_API_KEY: "sk-secret-should-not-leak",
  };
  const sanitized = buildSanitizedChildEnv({ CUSTOM_NODE_OPT: "enabled" }, fakeParentEnv);
  assert.equal(sanitized.PATH, "/usr/bin:/bin");
  assert.equal(sanitized.HOME, "/home/tester");
  assert.equal(sanitized.TMPDIR, "/tmp");
  assert.equal(sanitized.NODE_ENV, "test");
  assert.equal(sanitized.CUSTOM_NODE_OPT, "enabled");
  assert.equal(sanitized.GITHUB_TOKEN, undefined);
  assert.equal(sanitized.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(sanitized.OPENAI_API_KEY, undefined);

  // 2. Verify resolveNodeServerSpec forwards explicit per-node env overrides
  const superCliRoot = resolve(import.meta.dirname, "..");
  const specWithOverride = await resolveNodeServerSpec("super-cli", superCliRoot, {
    NODE_SPECIFIC_FLAG: "1",
  });
  assert.ok(specWithOverride);
  assert.deepEqual(specWithOverride.env, { NODE_SPECIFIC_FLAG: "1" });

  // 3. Spawn a live child via StdioMcpClient and verify secret parent env vars are NOT leaked
  const previousSecret = process.env.SUPER_CLI_TEST_SECRET_TOKEN;
  process.env.SUPER_CLI_TEST_SECRET_TOKEN = "do-not-leak-to-child";
  const childScript = `
    const readline = require("node:readline");
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      const req = JSON.parse(line);
      if (req.method === "env/echo") {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            leakedSecret: process.env.SUPER_CLI_TEST_SECRET_TOKEN ?? null,
            explicitOverride: process.env.EXPLICIT_CHILD_VAR ?? null,
            hasPath: Boolean(process.env.PATH),
          },
        }) + "\\n");
      }
    });
  `;
  const client = new StdioMcpClient({
    command: process.execPath,
    args: ["-e", childScript],
    env: { EXPLICIT_CHILD_VAR: "allowed-value" },
  });
  try {
    const res = await client.sendRequest("env/echo", {}, { timeoutMs: 5_000 });
    assert.equal(res.error, undefined);
    const result = res.result as {
      leakedSecret: string | null;
      explicitOverride: string | null;
      hasPath: boolean;
    };
    assert.equal(result.leakedSecret, null, "Parent secret env var must not leak to child MCP server");
    assert.equal(result.explicitOverride, "allowed-value");
    assert.equal(result.hasPath, true);
  } finally {
    await client.close();
    if (previousSecret === undefined) {
      delete process.env.SUPER_CLI_TEST_SECRET_TOKEN;
    } else {
      process.env.SUPER_CLI_TEST_SECRET_TOKEN = previousSecret;
    }
  }
});
