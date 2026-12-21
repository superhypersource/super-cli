import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { runCli } from "../src/cli.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { executeCoreTool } from "../src/core/tools.ts";
import { detectVerificationGates, runVerificationGates } from "../src/core/verify.ts";

async function seedHealthyRepo(
  repoDir: string,
  options: {
    scripts?: Record<string, string>;
    mcpEntry?: string;
    cargoToml?: boolean;
  } = {},
) {
  await mkdir(repoDir, { recursive: true });
  await Promise.all([
    writeFile(join(repoDir, "AGENTS.md"), "# Agents\n", "utf8"),
    writeFile(join(repoDir, "LICENSE"), "MIT\n", "utf8"),
    writeFile(join(repoDir, ".gitignore"), "node_modules/\n", "utf8"),
    mkdir(join(repoDir, "design"), { recursive: true }),
  ]);

  const mcpEntry = options.mcpEntry ?? "src/mcp/server.ts";
  if (mcpEntry) {
    const entryPath = join(repoDir, mcpEntry);
    await mkdir(dirname(entryPath), { recursive: true });
    await writeFile(entryPath, "export {};\n", "utf8");
  }

  if (options.scripts) {
    await writeFile(
      join(repoDir, "package.json"),
      JSON.stringify({ name: "fixture-repo", version: "0.0.1", scripts: options.scripts }, null, 2),
      "utf8",
    );
  }

  if (options.cargoToml) {
    await writeFile(
      join(repoDir, "Cargo.toml"),
      '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
      "utf8",
    );
  }
}

test("super verify fails with exit code 1 when typecheck, test, or build gate fails", async () => {
  for (const failingGate of ["typecheck", "test", "build"] as const) {
    const tempDir = await mkdtemp(join(tmpdir(), `super-cli-verify-${failingGate}-`));
    try {
      const scripts: Record<string, string> = {
        typecheck: `${process.execPath} -e "console.log('typecheck ok')"`,
        test: `${process.execPath} -e "console.log('test ok')"`,
        build: `${process.execPath} -e "console.log('build ok')"`,
      };
      scripts[failingGate] = `${process.execPath} -e "console.error('${failingGate} boom'); process.exit(2)"`;

      await seedHealthyRepo(tempDir, { scripts });

      const out: string[] = [];
      const exitCode = await runCli(["verify", "--json"], {
        cwd: tempDir,
        stdout: (line) => out.push(line),
        stderr: () => {},
      });

      assert.equal(exitCode, 1, `Expected exit code 1 when ${failingGate} fails`);
      const payload = JSON.parse(out.join("\n")) as {
        ok: boolean;
        data: {
          gates: {
            passed: boolean;
            total: number;
            failedCount: number;
            gates: Array<{
              name: string;
              status: string;
              ok: boolean;
              exitCode: number | null;
              durationMs: number;
              stderr: string;
            }>;
          };
        };
      };

      assert.equal(payload.ok, false);
      assert.equal(payload.data.gates.passed, false);
      assert.equal(payload.data.gates.total, 3);
      assert.equal(payload.data.gates.failedCount, 1);

      const failed = payload.data.gates.gates.find((g) => g.name === failingGate);
      assert.ok(failed, `Expected gate report for ${failingGate}`);
      assert.equal(failed.ok, false);
      assert.equal(failed.status, "failed");
      assert.equal(failed.exitCode, 2);
      assert.ok(failed.durationMs >= 0);
      assert.ok(failed.stderr.includes(`${failingGate} boom`));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
});

test("super verify --path ./subdir resolves relative path once from parent directory", async () => {
  const parentDir = await mkdtemp(join(tmpdir(), "super-cli-relpath-parent-"));
  const subdir = join(parentDir, "subdir");
  try {
    await seedHealthyRepo(subdir, {
      scripts: {
        typecheck: `${process.execPath} -e "console.log('tc pass')"`,
        test: `${process.execPath} -e "console.log('test pass')"`,
        build: `${process.execPath} -e "console.log('build pass')"`,
      },
    });

    const out: string[] = [];
    const exitCode = await runCli(["verify", "--path", "./subdir", "--json"], {
      cwd: parentDir,
      stdout: (line) => out.push(line),
      stderr: () => {},
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(out.join("\n")) as {
      ok: boolean;
      data: {
        targetDir: string;
        doctor: { targetDir: string; healthy: boolean };
        gates: { passed: boolean; total: number; passedCount: number };
      };
    };

    assert.equal(payload.ok, true);
    assert.equal(payload.data.targetDir, subdir);
    assert.equal(payload.data.doctor.targetDir, subdir);
    assert.equal(payload.data.doctor.healthy, true);
    assert.equal(payload.data.gates.passed, true);
    assert.equal(payload.data.gates.total, 3);
    assert.equal(payload.data.gates.passedCount, 3);
  } finally {
    await rm(parentDir, { recursive: true, force: true });
  }
});

test("detectVerificationGates detects Cargo.toml alongside package.json scripts", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-cargo-detect-"));
  try {
    await seedHealthyRepo(tempDir, {
      scripts: { test: `${process.execPath} -e "process.exit(0)"` },
      cargoToml: true,
    });
    const specs = await detectVerificationGates(tempDir);
    assert.deepEqual(
      specs.map((s) => s.name),
      ["test", "cargo test"],
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runVerificationGates enforces per-gate timeouts and bounded output capture", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-gate-limits-"));
  try {
    await seedHealthyRepo(tempDir, {
      scripts: {
        typecheck: `${process.execPath} -e "process.stdout.write('A'.repeat(2000))"`,
        test: `${process.execPath} -e "setTimeout(() => {}, 10000)"`,
      },
    });

    const report = await runVerificationGates(tempDir, {
      timeoutMs: 1_500,
      maxOutputChars: 120,
      env: { ...process.env, SUPER_VERIFY_ACTIVE_DIRS: "" },
    });

    assert.equal(report.passed, false);
    const tcGate = report.gates.find((g) => g.name === "typecheck");
    assert.ok(tcGate);
    assert.equal(tcGate.ok, true);
    assert.ok(tcGate.stdout.includes("...[truncated]"));
    assert.ok(tcGate.stdout.length < 200);

    const testGate = report.gates.find((g) => g.name === "test");
    assert.ok(testGate);
    assert.equal(testGate.ok, false);
    assert.equal(testGate.status, "timed_out");
    assert.equal(testGate.timedOut, true);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("super_mesh separates .github docs repo from executable MCP servers", async () => {
  const orgDir = await mkdtemp(join(tmpdir(), "super-cli-mesh-docs-"));
  try {
    await seedHealthyRepo(join(orgDir, "super-cli"), { mcpEntry: "src/mcp/server.ts" });
    await seedHealthyRepo(join(orgDir, "devstack-box"), { mcpEntry: "src/mcp.js" });

    const dotGithubDir = join(orgDir, ".github");
    await mkdir(join(dotGithubDir, "design"), { recursive: true });
    await Promise.all([
      writeFile(join(dotGithubDir, "AGENTS.md"), "# Agents\n", "utf8"),
      writeFile(join(dotGithubDir, "LICENSE"), "MIT\n", "utf8"),
      writeFile(join(dotGithubDir, ".gitignore"), "node_modules/\n", "utf8"),
      writeFile(join(dotGithubDir, "MANIFESTO.md"), "# Manifesto\n", "utf8"),
    ]);

    const res = await executeCoreTool(
      "super_mesh",
      { path: orgDir },
      { cwd: orgDir, backend: createRuntimeBackend() },
    );

    assert.equal(res.ok, true);
    const data = res.data as {
      nodeCount: number;
      mcpReadyCount: number;
      nodes: Array<{ name: string; kind: string; mcpReady: boolean; docsReady?: boolean }>;
      nextActions: string[];
    };

    assert.equal(data.nodeCount, 3);
    assert.equal(data.mcpReadyCount, 2);

    const githubNode = data.nodes.find((n) => n.name === ".github");
    assert.ok(githubNode);
    assert.equal(githubNode.kind, "docs");
    assert.equal(githubNode.mcpReady, false);
    assert.equal(githubNode.docsReady, true);
    assert.ok(!data.nextActions.some((a) => a.startsWith(".github:")));
  } finally {
    await rm(orgDir, { recursive: true, force: true });
  }
});
