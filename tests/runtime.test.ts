import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import type { RuntimeBackend } from "../src/types.ts";

interface SharedVector {
  id: string;
  parts: string[];
  expected: Array<{ ruleId: string; severity: string }>;
}

const repoRoot = resolve(import.meta.dirname, "..");
const nativeAddonPath = resolve(repoRoot, "native", "super_cli_native.node");
const vectorsPath = resolve(repoRoot, "tests", "fixtures", "secret-scanner-vectors.json");
const sharedVectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as SharedVector[];

test("createRuntimeBackend reports phase1-ts when native addon is absent and phase2-rust when built", () => {
  const fallbackBackend = createRuntimeBackend({
    nativeAddonPath: resolve(repoRoot, "native", "nonexistent_addon.node"),
  });
  assert.equal(fallbackBackend.id, "phase1-ts");
  assert.equal(fallbackBackend.getInfo(repoRoot).backend, "phase1-ts");

  const forcedTs = createRuntimeBackend({ forceBackend: "phase1-ts" });
  assert.equal(forcedTs.id, "phase1-ts");

  const defaultBackend = createRuntimeBackend();
  const expectedId = existsSync(nativeAddonPath) ? "phase2-rust" : "phase1-ts";
  assert.equal(defaultBackend.id, expectedId);
  assert.equal(defaultBackend.getInfo(repoRoot).backend, expectedId);
});

async function assertSharedVectorSuite(backend: RuntimeBackend): Promise<void> {
  assert.ok(sharedVectors.length >= 15, "Expected at least 15 shared secret scanner vectors");

  for (const vector of sharedVectors) {
    const tempDir = await mkdtemp(join(tmpdir(), `super-cli-vec-${vector.id}-`));
    try {
      await writeFile(join(tempDir, "vector.txt"), vector.parts.join(""), "utf8");
      const report = await backend.scanSecrets(tempDir);
      assert.equal(report.backend, backend.id);
      assert.equal(report.filesScanned, 1);

      const actual = report.findings.map((f) => ({
        ruleId: f.ruleId,
        severity: f.severity,
      }));
      assert.deepEqual(
        actual,
        vector.expected,
        `Backend '${backend.id}' failed shared vector '${vector.id}'`,
      );

      for (const finding of report.findings) {
        assert.ok(
          finding.preview.includes("****"),
          `Expected redacted preview for vector '${vector.id}' on backend '${backend.id}'`,
        );
        assert.ok(finding.remediation.length > 0);
      }

      const hasBlocking = vector.expected.some(
        (e) => e.severity === "CRITICAL" || e.severity === "HIGH",
      );
      assert.equal(report.passed, !hasBlocking);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}

test("phase1-ts backend passes all shared secret scanner vectors including Stripe and entropy rules", async () => {
  const tsBackend = createRuntimeBackend({ forceBackend: "phase1-ts" });
  await assertSharedVectorSuite(tsBackend);
});

test("phase2-rust and phase1-ts backends produce identical deterministic reports including .env detection", async () => {
  const tsBackend = createRuntimeBackend({ forceBackend: "phase1-ts" });
  const activeBackend = createRuntimeBackend();

  if (existsSync(nativeAddonPath)) {
    assert.equal(activeBackend.id, "phase2-rust");
    await assertSharedVectorSuite(activeBackend);
  }

  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-parity-"));
  try {
    const stripeKey = ["sk_live_", "9988776655AaBbCcDdEeFfGg"].join("");
    const entropyVal = "k9LmN2pQrS5tUvW8xYzA3bCdEfGhIj";
    await writeFile(join(tempDir, ".env"), "LOCAL_FLAG=true\n", "utf8");
    await writeFile(join(tempDir, ".env.example"), "LOCAL_FLAG=placeholder\n", "utf8");
    await writeFile(
      join(tempDir, "secrets.ts"),
      `const stripe = "${stripeKey}";\nconst AUTH_TOKEN = "${entropyVal}";\n`,
      "utf8",
    );

    const tsReport = await tsBackend.scanSecrets(tempDir);
    const activeReport = await activeBackend.scanSecrets(tempDir);

    assert.equal(tsReport.passed, false);
    assert.ok(tsReport.findings.some((f) => f.rule === "dotenv-file" && f.severity === "HIGH"));
    assert.ok(tsReport.findings.some((f) => f.ruleId === "HYP-SEC-003" && f.severity === "CRITICAL"));
    assert.ok(tsReport.findings.some((f) => f.ruleId === "HYP-SEC-006" && f.severity === "WARN"));
    assert.ok(!tsReport.findings.some((f) => f.file.endsWith(".env.example")));

    // Compare everything except backend id
    const { backend: _tsId, ...tsRest } = tsReport;
    const { backend: _activeId, ...activeRest } = activeReport;
    assert.deepEqual(activeRest, tsRest);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
