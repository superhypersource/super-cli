import assert from "node:assert/strict";
import test from "node:test";
import { createRuntimeBackend } from "../../src/core/runtime.ts";
import { executeCoreTool } from "../../src/core/tools.ts";
import {
  requireSiblingServerSpec,
  resolveIntegrationOrgRoot,
  SUPER_CLI_ROOT,
} from "./workspace.ts";

function makeCtx(cwd = SUPER_CLI_ROOT) {
  return {
    cwd,
    backend: createRuntimeBackend(),
  };
}

test("orchestrator executes live multi-repo tool chain across super-cli, devstack-box, and hypergit", async () => {
  const orgRoot = resolveIntegrationOrgRoot();

  await requireSiblingServerSpec("super-cli", orgRoot);
  await requireSiblingServerSpec("devstack-box", orgRoot);
  await requireSiblingServerSpec("hypergit", orgRoot);

  const steps: Array<{ node: string; tool: string; arguments?: Record<string, unknown> }> = [
    { node: "super-cli", tool: "super_status", arguments: {} },
    {
      node: "devstack-box",
      tool: "devstack_plan_idea",
      arguments: { idea: "AI clinic app with Postgres" },
    },
    {
      node: "hypergit",
      tool: "hypergit_inspect_repo",
      arguments: { demo: true },
    },
  ];

  const runRes = await executeCoreTool(
    "super_mesh_run",
    {
      path: orgRoot,
      traceId: "trace-live-chain",
      steps,
    },
    makeCtx(SUPER_CLI_ROOT),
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
});

test("super_mesh --probe verifies live MCP 2025-03-26 readiness across all sibling product repos", async () => {
  const orgRoot = resolveIntegrationOrgRoot();

  for (const requiredNode of ["super-cli", "devstack-box", "hypergit", "repostitch"]) {
    await requireSiblingServerSpec(requiredNode, orgRoot);
  }

  const probeRes = await executeCoreTool(
    "super_mesh",
    { path: orgRoot, probe: true },
    makeCtx(SUPER_CLI_ROOT),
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
});
