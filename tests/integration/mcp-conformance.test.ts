import assert from "node:assert/strict";
import test from "node:test";
import { runMcpContractConformance } from "../../src/mcp/conformance.ts";
import { requireSiblingServerSpec, resolveIntegrationOrgRoot } from "./workspace.ts";

const SIBLING_TARGETS: Array<{
  node: string;
  progressToolCall?: { name: string; arguments?: Record<string, unknown> };
}> = [
  {
    node: "devstack-box",
    progressToolCall: {
      name: "devstack_plan_idea",
      arguments: { idea: "Simple blog with Postgres" },
    },
  },
  {
    node: "hypergit",
    progressToolCall: {
      name: "hypergit_inspect_repo",
      arguments: { demo: true },
    },
  },
  {
    node: "repostitch",
  },
];

for (const target of SIBLING_TARGETS) {
  test(`shared MCP 2025-03-26 conformance suite validates sibling repo ${target.node}`, async () => {
    const orgRoot = resolveIntegrationOrgRoot();
    const { spec } = await requireSiblingServerSpec(target.node, orgRoot);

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
  });
}
