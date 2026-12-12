import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HARD_MAX_REA_ITERATIONS, runReaLoop } from "../src/core/rea.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { executeCoreTool } from "../src/core/tools.ts";
import type { ReaFinding, ReaLoopReport } from "../src/types.ts";

test("runReaLoop iterates Research, Engineer, and Audit until fixable findings pass within maxIterations", async () => {
  const remaining = new Set(["missing-a", "missing-b"]);

  const report = await runReaLoop({
    maxIterations: 3,
    timeoutMs: 5000,
    autoRemediate: true,
    research: async () => {
      const findings: ReaFinding[] = [...remaining].map((id) => ({
        id,
        source: "doctor",
        severity: "error",
        message: `Missing ${id}`,
        fixable: true,
      }));
      return {
        passed: findings.length === 0,
        findings,
        nextActions: findings.map((f) => `Create ${f.id}`),
        audit: { remaining: [...remaining] },
      };
    },
    engineer: async (findings) => {
      // Fix one finding per iteration to exercise multi-cycle REA trace
      const first = findings[0];
      if (!first) return [];
      remaining.delete(first.id);
      return [
        {
          findingId: first.id,
          action: `fix-${first.id}`,
          applied: true,
          reversible: true,
          detail: `Resolved ${first.id}`,
        },
      ];
    },
  });

  assert.equal(report.passed, true);
  assert.equal(report.stopReason, "passed");
  assert.equal(report.iterationsRun, 2);
  assert.equal(report.trace.length, 2);
  assert.equal(report.trace[0].research.findingCount, 2);
  assert.equal(report.trace[0].engineer.attempted, true);
  assert.equal(report.trace[0].audit.remainingFindings, 1);
  assert.equal(report.trace[1].research.findingCount, 1);
  assert.equal(report.trace[1].audit.passed, true);
  assert.equal(report.trace[1].audit.remainingFindings, 0);
});

test("runReaLoop enforces hard maxIterations cap, wall-clock timeout, and no-progress stop", async () => {
  // 1. No-progress detection stops immediately when findings signature doesn't change
  const noProgress = await runReaLoop({
    maxIterations: 99,
    timeoutMs: 5000,
    autoRemediate: true,
    research: async () => ({
      passed: false,
      findings: [
        { id: "stuck-1", source: "doctor", severity: "error", message: "Stuck", fixable: true },
      ],
      nextActions: ["Manual fix"],
      audit: {},
    }),
    engineer: async () => [
      {
        findingId: "stuck-1",
        action: "noop-fix",
        applied: true,
        reversible: true,
        detail: "Attempted fix without changing state",
      },
    ],
  });

  assert.equal(noProgress.passed, false);
  assert.equal(noProgress.maxIterations, HARD_MAX_REA_ITERATIONS);
  assert.equal(noProgress.stopReason, "no_progress");
  assert.equal(noProgress.iterationsRun, 1);

  // 2. Wall-clock timeout stops cleanly
  let fakeNow = 1_000;
  const timedOut = await runReaLoop({
    maxIterations: 5,
    timeoutMs: 100,
    autoRemediate: true,
    now: () => fakeNow,
    research: async (iter) => {
      fakeNow += 150;
      return {
        passed: false,
        findings: [
          { id: `item-${iter}`, source: "doctor", severity: "error", message: "Slow", fixable: true },
        ],
        nextActions: [],
        audit: {},
      };
    },
    engineer: async () => [
      { findingId: "item-1", action: "fix", applied: true, reversible: true, detail: "done" },
    ],
  });

  assert.equal(timedOut.passed, false);
  assert.equal(timedOut.stopReason, "timeout");
});

test("super_verify runs bounded REA remediation locally when autoRemediate is true", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-rea-verify-"));
  try {
    // Seed an MCP entry so standalone mesh passes, but omit Manifesto files
    await mkdir(join(tempDir, "src", "mcp"), { recursive: true });
    await writeFile(join(tempDir, "src", "mcp", "server.ts"), "export {};\n", "utf8");

    // Without autoRemediate: read-only, does not create missing files
    const readOnly = await executeCoreTool(
      "super_verify",
      { path: tempDir },
      { cwd: tempDir, backend: createRuntimeBackend() },
    );
    assert.equal(readOnly.ok, false);
    const readOnlyData = readOnly.data as { rea: ReaLoopReport };
    assert.equal(readOnlyData.rea.stopReason, "no_remediation_available");
    await assert.rejects(access(join(tempDir, "AGENTS.md")));

    // With autoRemediate: creates missing Manifesto entries locally and passes on re-audit
    const remediated = await executeCoreTool(
      "super_verify",
      { path: tempDir, autoRemediate: true, maxIterations: 3 },
      { cwd: tempDir, backend: createRuntimeBackend() },
    );
    assert.equal(remediated.ok, true);
    const remData = remediated.data as { rea: ReaLoopReport };
    assert.equal(remData.rea.passed, true);
    assert.equal(remData.rea.stopReason, "passed");
    assert.equal(remData.rea.iterationsRun, 1);
    assert.equal(remData.rea.trace[0].engineer.attempted, true);
    assert.ok(remData.rea.trace[0].engineer.actions.length >= 4);
    await access(join(tempDir, "AGENTS.md"));
    await access(join(tempDir, "LICENSE"));
    await access(join(tempDir, ".gitignore"));
    await access(join(tempDir, "design"));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
