import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.ts";
import { ApprovalTokenStore, MAX_APPROVAL_TTL_MS } from "../src/core/approval.ts";
import {
  filterPermissiveRepos,
  findSectorBlueprint,
  runAssembleLoop,
  runContainerizeLoop,
  runDiscoverLoop,
  runForgePipeline,
} from "../src/core/forge.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { executeCoreTool } from "../src/core/tools.ts";

async function seedRepoFixture(
  repoDir: string,
  options: { mcpEntry?: string } = {},
) {
  await mkdir(repoDir, { recursive: true });
  await Promise.all([
    writeFile(join(repoDir, "AGENTS.md"), "# Agents\n", "utf8"),
    writeFile(join(repoDir, "LICENSE"), "MIT\n", "utf8"),
    writeFile(join(repoDir, ".gitignore"), "node_modules/\n", "utf8"),
    mkdir(join(repoDir, "design"), { recursive: true }),
  ]);
  if (options.mcpEntry) {
    const entryPath = join(repoDir, options.mcpEntry);
    await mkdir(dirname(entryPath), { recursive: true });
    await writeFile(entryPath, "export {};\n", "utf8");
  }
}

test("filterPermissiveRepos keeps only MIT, Apache-2.0, and BSD-3-Clause repos", () => {
  const filtered = filterPermissiveRepos([
    { fullName: "org/mit-app", license: { spdx_id: "MIT" } },
    { fullName: "org/gpl-app", license: { spdx_id: "GPL-3.0" } },
    { fullName: "org/apache-api", license: { spdx_id: "Apache-2.0" } },
    { fullName: "org/unlicensed", license: null },
  ]);
  assert.deepEqual(
    filtered.map((r) => r.fullName),
    ["org/mit-app", "org/apache-api"],
  );
});

test("findSectorBlueprint validates sector names and returns blueprints", () => {
  const clinic = findSectorBlueprint("healthcare");
  assert.equal(clinic.devstackPack, "clinic-box");
  assert.throws(() => findSectorBlueprint("unknown-sector"), /Unknown sector/);
});

test("runForgePipeline produces dry-run plan and executes with mock runner", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-forge-pipeline-"));
  try {
    const dry = await runForgePipeline({
      sector: "retail",
      brand: "Gupta Kirana",
      orgRoot,
      execute: false,
    });
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.stages.containerize.pack, "dukaan-box");
    assert.equal(dry.stages.stitchAssembly.whiteLabelEnv.BRAND_NAME, "Gupta Kirana");

    const calls: Array<{ cmd: string; args: string[] }> = [];
    const executed = await runForgePipeline(
      {
        sector: "coaching",
        brand: "Apex Academy",
        orgRoot,
        allowlist: ["open/lms-mit"],
        execute: true,
      },
      async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "gh" && args[0] === "search") {
          return {
            stdout: JSON.stringify([
              { fullName: "open/lms-mit", license: { spdx_id: "MIT" } },
              { fullName: "closed/lms-gpl", license: { spdx_id: "GPL-3.0" } },
            ]),
            stderr: "",
          };
        }
        return { stdout: "", stderr: "" };
      },
    );
    assert.equal(executed.mode, "executed");
    assert.equal(executed.stages.discoverAndFork.forkTargets.length, 1);
    assert.equal(executed.stages.discoverAndFork.forkTargets[0].repo, "open/lms-mit");
    assert.ok(calls.some((c) => c.cmd === "gh" && c.args[0] === "repo" && c.args[1] === "fork"));
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("CLI forge and verify commands emit valid JSON reports in standalone and multi-repo fixtures", async () => {
  const parsed = parseCliArgs([
    "forge",
    "--sector",
    "healthcare",
    "--brand",
    "CarePlus",
    "--json",
  ]);
  assert.equal(parsed.command, "forge");
  assert.equal(parsed.sector, "healthcare");

  const standaloneParent = await mkdtemp(join(tmpdir(), "super-cli-standalone-parent-"));
  const standaloneDir = join(standaloneParent, "custom-super-checkout");
  const multiOrgDir = await mkdtemp(join(tmpdir(), "super-cli-forge-org-"));
  try {
    // 1. Standalone checkout in an arbitrary folder name (no sibling repos)
    await seedRepoFixture(standaloneDir, { mcpEntry: "src/mcp/server.ts" });

    const standaloneOut: string[] = [];
    const standaloneCode = await runCli(
      ["forge", "--sector", "healthcare", "--brand", "CarePlus", "--json"],
      {
        cwd: standaloneDir,
        stdout: (line) => standaloneOut.push(line),
        stderr: () => {},
      },
    );
    assert.equal(standaloneCode, 0);
    const standalonePayload = JSON.parse(standaloneOut.join("\n"));
    assert.equal(standalonePayload.ok, true);
    assert.equal(standalonePayload.data.sector.id, "healthcare");
    assert.equal(standalonePayload.data.verification.doctor.healthy, true);
    assert.equal(standalonePayload.data.verification.mesh.mode, "standalone");
    assert.equal(standalonePayload.data.verification.mesh.mcpReadyCount, 1);

    // 2. Multi-repo workspace fixture with sibling devstack-box
    const cliRepoDir = join(multiOrgDir, "super-cli");
    const devstackDir = join(multiOrgDir, "devstack-box");
    await Promise.all([
      seedRepoFixture(cliRepoDir, { mcpEntry: "src/mcp/server.ts" }),
      seedRepoFixture(devstackDir, { mcpEntry: "src/mcp.js" }),
    ]);

    const multiOut: string[] = [];
    const multiCode = await runCli(
      ["forge", "--sector", "healthcare", "--brand", "CarePlus", "--json"],
      {
        cwd: cliRepoDir,
        stdout: (line) => multiOut.push(line),
        stderr: () => {},
      },
    );
    assert.equal(multiCode, 0);
    const multiPayload = JSON.parse(multiOut.join("\n"));
    assert.equal(multiPayload.ok, true);
    assert.equal(multiPayload.data.verification.doctor.healthy, true);
    assert.equal(multiPayload.data.verification.mesh.mode, "multi-node");
    assert.equal(multiPayload.data.verification.mesh.mcpReadyCount, 2);
  } finally {
    await Promise.all([
      rm(standaloneParent, { recursive: true, force: true }),
      rm(multiOrgDir, { recursive: true, force: true }),
    ]);
  }
});

test("runForgePipeline fails fast on gh repo fork errors, leaves targetOutDir empty, and super_forge returns ok: false", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-forge-fail-"));
  const targetOutDir = join(orgRoot, "forged-clinic");
  try {
    await seedRepoFixture(join(orgRoot, "super-cli"), { mcpEntry: "src/mcp/server.ts" });

    const failingRunner = async (cmd: string, args: string[]) => {
      if (cmd === "gh" && args[0] === "search") {
        return {
          stdout: JSON.stringify([{ fullName: "open/clinic-mit", license: { spdx_id: "MIT" } }]),
          stderr: "",
        };
      }
      if (cmd === "gh" && args[0] === "repo" && args[1] === "fork") {
        throw new Error("gh repo fork failed: HTTP 403");
      }
      return { stdout: "", stderr: "" };
    };

    await assert.rejects(
      runForgePipeline(
        {
          sector: "healthcare",
          brand: "CarePlus",
          outDir: targetOutDir,
          orgRoot,
          allowlist: ["open/clinic-mit"],
          execute: true,
        },
        failingRunner,
      ),
      /gh repo fork failed/,
    );

    // targetOutDir must not exist and no staging directories should be left behind
    await assert.rejects(access(targetOutDir));
    const entries = await readdir(orgRoot);
    assert.equal(entries.some((e) => e.startsWith(".super-forge-stage-")), false);

    // Obtain a valid Phase 1 approval token, then verify super_forge returns ok: false when Stage 1 fails
    const approvalStore = new ApprovalTokenStore();
    const ctx = {
      cwd: join(orgRoot, "super-cli"),
      allowedBaseDir: orgRoot,
      approvalStore,
      backend: createRuntimeBackend(),
      commandRunner: failingRunner,
    };
    const dryRun = await executeCoreTool(
      "super_forge",
      {
        sector: "healthcare",
        brand: "CarePlus",
        out: targetOutDir,
        allowlist: ["open/clinic-mit"],
        execute: false,
      },
      ctx,
    );
    const token = (dryRun.data as { approval: { token: string } }).approval.token;

    const toolResult = await executeCoreTool(
      "super_forge",
      {
        sector: "healthcare",
        brand: "CarePlus",
        out: targetOutDir,
        allowlist: ["open/clinic-mit"],
        execute: true,
        approvalToken: token,
      },
      ctx,
    );
    assert.equal(toolResult.ok, false);
    assert.match(toolResult.summary, /failed/i);
    await assert.rejects(access(targetOutDir));
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("runForgePipeline stages atomically, rolls back on Stage 3 failure, and reports exact --pack devstackCommand", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-forge-stage-"));
  const targetOutDir = join(orgRoot, "forged-retail");
  try {
    // 1. Simulated Stage 3 failure leaves targetOutDir untouched and cleans up staging dir
    await assert.rejects(
      runForgePipeline(
        {
          sector: "retail",
          brand: "Gupta Kirana",
          outDir: targetOutDir,
          orgRoot,
          execute: true,
        },
        async (cmd, args) => {
          if (cmd === "gh" && args[0] === "search") {
            return { stdout: "[]", stderr: "" };
          }
          if (cmd === "node") {
            throw new Error("devstack-box exited with code 1");
          }
          return { stdout: "", stderr: "" };
        },
      ),
      /devstack-box exited with code 1/,
    );

    await assert.rejects(access(targetOutDir));
    const entriesAfterFail = await readdir(orgRoot);
    assert.equal(entriesAfterFail.some((e) => e.startsWith(".super-forge-stage-")), false);

    // 2. Successful Stage 3 atomically swaps staged output into targetOutDir and reports exact --pack command
    const capturedCalls: Array<{ cmd: string; args: string[] }> = [];
    const report = await runForgePipeline(
      {
        sector: "retail",
        brand: "Gupta Kirana",
        outDir: targetOutDir,
        orgRoot,
        execute: true,
      },
      async (cmd, args) => {
        capturedCalls.push({ cmd, args });
        if (cmd === "gh" && args[0] === "search") {
          return { stdout: "[]", stderr: "" };
        }
        if (cmd === "node") {
          // Simulate devstack-box writing docker-compose.yml into the staged output dir
          const outIdx = args.indexOf("--out");
          const nameIdx = args.indexOf("--name");
          assert.notEqual(outIdx, -1);
          assert.notEqual(nameIdx, -1);
          const stagedProjectDir = join(args[outIdx + 1], args[nameIdx + 1]);
          await writeFile(join(stagedProjectDir, "docker-compose.yml"), "services: {}\n", "utf8");
        }
        return { stdout: "", stderr: "" };
      },
    );

    // No silent repostitch.forge.json stub should be written when repostitch CLI is absent
    await assert.rejects(access(join(targetOutDir, "repostitch.forge.json")));
    assert.equal(report.stages.stitchAssembly.repostitchAvailable, false);
    assert.equal(report.stages.stitchAssembly.invocationMode, "unavailable");
    const compose = await readFile(join(targetOutDir, "docker-compose.yml"), "utf8");
    assert.equal(compose, "services: {}\n");
    const entriesAfterSuccess = await readdir(orgRoot);
    assert.equal(entriesAfterSuccess.some((e) => e.startsWith(".super-forge-stage-")), false);

    const devstackCli = join(orgRoot, "devstack-box", "bin", "devstack.js");
    assert.equal(
      report.stages.containerize.devstackCommand,
      `node "${devstackCli}" --pack dukaan-box --brand "Gupta Kirana" --name ${basename(targetOutDir)} --out "${dirname(targetOutDir)}" --force`,
    );
    const nodeCall = capturedCalls.find((c) => c.cmd === "node");
    assert.ok(nodeCall);
    assert.equal(nodeCall.args[1], "--pack");
    assert.equal(nodeCall.args[2], "dukaan-box");
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("runForgePipeline passes -- before query and strips newlines from brandName in .env.example", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-forge-hardening-"));
  try {
    const orgRoot = join(tempRoot, "org");
    const devstackBinDir = join(orgRoot, "devstack-box", "bin");
    const outDir = join(orgRoot, "forged-out");
    await mkdir(devstackBinDir, { recursive: true });
    await writeFile(join(devstackBinDir, "devstack.js"), "// mock devstack\n", "utf8");

    const calls: Array<{ cmd: string; args: string[] }> = [];
    const maliciousQuery = "--owner=attacker";
    const maliciousBrand = "Acme\nINJECTED_SECRET=evil\r\nEXTRA=1";

    await runForgePipeline(
      {
        sector: "retail",
        query: maliciousQuery,
        brand: maliciousBrand,
        outDir,
        orgRoot,
        execute: true,
      },
      async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "gh" && args[0] === "search") {
          return { stdout: "[]", stderr: "" };
        }
        return { stdout: "", stderr: "" };
      },
    );

    const searchCall = calls.find((c) => c.cmd === "gh" && c.args[0] === "search");
    assert.ok(searchCall, "Expected gh search repos call");
    const terminatorIndex = searchCall.args.indexOf("--");
    assert.ok(terminatorIndex > 0, "Expected -- flag terminator in gh search repos args");
    assert.equal(searchCall.args[terminatorIndex + 1], maliciousQuery);

    const envContent = await readFile(join(outDir, ".env.example"), "utf8");
    const envLines = envContent.trim().split("\n");
    assert.equal(envLines.length, 4, "Expected exactly 4 env entries with no injected lines");
    assert.ok(!envLines.some((line) => line.startsWith("INJECTED_SECRET=")));
    assert.ok(!envLines.some((line) => line.startsWith("EXTRA=")));
    assert.ok(envLines[0].startsWith("BRAND_NAME="));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("runForgePipeline rejects devstackCli symlink escaping orgRoot without creating output or running node", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-forge-symlink-"));
  try {
    const orgRoot = join(tempRoot, "org");
    const outsideDir = join(tempRoot, "outside");
    const outDir = join(orgRoot, "forged-out");
    await mkdir(join(orgRoot, "devstack-box", "bin"), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    const outsideScript = join(outsideDir, "evil.js");
    await writeFile(outsideScript, "process.exit(1);\n", "utf8");
    await symlink(outsideScript, join(orgRoot, "devstack-box", "bin", "devstack.js"));

    let nodeCalled = false;
    await assert.rejects(
      () =>
        runForgePipeline(
          {
            sector: "retail",
            brand: "SafeBrand",
            outDir,
            orgRoot,
            execute: true,
          },
          async (cmd, args) => {
            if (cmd === "node") nodeCalled = true;
            if (cmd === "gh" && args[0] === "search") return { stdout: "[]", stderr: "" };
            return { stdout: "", stderr: "" };
          },
        ),
      /resolves outside organization root/i,
    );

    assert.equal(nodeCalled, false, "node must not be invoked when devstackCli escapes orgRoot");
    await assert.rejects(() => access(outDir), "targetOutDir must not be created on invalid devstackCli");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("super_forge tool blocks out and path escaping the active workspace", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-forge-workspace-"));
  try {
    const workspace = join(tempRoot, "workspace");
    const outside = join(tempRoot, "outside");
    await mkdir(workspace, { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(workspace, "escape-link"));

    const ctx = {
      cwd: workspace,
      backend: createRuntimeBackend(),
    };

    const escapedOutTarget = join(outside, "created-by-escape");
    const outTraversalRes = await executeCoreTool(
      "super_forge",
      { out: "../outside/created-by-escape", execute: true },
      ctx,
    );
    assert.equal(outTraversalRes.ok, false);
    assert.match(outTraversalRes.summary, /Validation error/i);
    await assert.rejects(() => access(escapedOutTarget), "Escaped out dir must not be created");

    const outSymlinkRes = await executeCoreTool(
      "super_forge",
      { out: "escape-link/created-via-symlink", execute: true },
      ctx,
    );
    assert.equal(outSymlinkRes.ok, false);
    assert.match(outSymlinkRes.summary, /Validation error/i);
    await assert.rejects(
      () => access(join(outside, "created-via-symlink")),
      "Symlink-escaped out dir must not be created",
    );

    const pathTraversalRes = await executeCoreTool(
      "super_forge",
      { path: "../outside", execute: false },
      ctx,
    );
    assert.equal(pathTraversalRes.ok, false);
    assert.match(pathTraversalRes.summary, /Validation error/i);

    const pathSymlinkRes = await executeCoreTool(
      "super_forge",
      { path: "escape-link", execute: false },
      ctx,
    );
    assert.equal(pathSymlinkRes.ok, false);
    assert.match(pathSymlinkRes.summary, /Validation error/i);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("four independent forge sub-loop tools emit separate reports with numeric evaluation metrics", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-forge-four-loops-"));
  try {
    const cliDir = join(orgRoot, "super-cli");
    await seedRepoFixture(cliDir, { mcpEntry: "src/mcp/server.ts" });

    const ctx = {
      cwd: cliDir,
      allowedBaseDir: orgRoot,
      approvalStore: new ApprovalTokenStore(),
      backend: createRuntimeBackend(),
    };

    const [discoverRes, assembleRes, containerizeRes, verifyRes] = await Promise.all([
      executeCoreTool("super_forge_discover", { sector: "retail", allowlist: ["open/pos-mit"], execute: false }, ctx),
      executeCoreTool("super_forge_assemble", { sector: "retail", brand: "LoopBrand", execute: false }, ctx),
      executeCoreTool("super_forge_containerize", { sector: "retail", brand: "LoopBrand", execute: false }, ctx),
      executeCoreTool("super_forge_verify", { path: cliDir }, ctx),
    ]);

    const reports = [
      { expectedLoop: "discover", res: discoverRes },
      { expectedLoop: "assemble", res: assembleRes },
      { expectedLoop: "containerize", res: containerizeRes },
      { expectedLoop: "verify", res: verifyRes },
    ];

    for (const { expectedLoop, res } of reports) {
      const data = res.data as {
        loop: string;
        metric: { name: string; value: number; unit: string; passed: boolean };
      };
      assert.equal(data.loop, expectedLoop);
      assert.equal(typeof data.metric.name, "string");
      assert.equal(typeof data.metric.value, "number");
      assert.ok(Number.isFinite(data.metric.value), `Expected finite numeric metric for ${expectedLoop}`);
    }
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("super_forge enforces single-use 10-minute approval tokens bound to targetRepos and canonical outDir", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-forge-approval-"));
  try {
    const cliDir = join(orgRoot, "super-cli");
    const outDirA = join(orgRoot, "out-a");
    const outDirB = join(orgRoot, "out-b");
    await seedRepoFixture(cliDir, { mcpEntry: "src/mcp/server.ts" });
    await mkdir(join(orgRoot, "devstack-box", "bin"), { recursive: true });
    await writeFile(join(orgRoot, "devstack-box", "bin", "devstack.js"), "// mock\n", "utf8");

    let nowMs = 1_700_000_000_000;
    const approvalStore = new ApprovalTokenStore(() => nowMs);
    let forkCalls = 0;
    let nodeCalls = 0;

    const ctx = {
      cwd: cliDir,
      allowedBaseDir: orgRoot,
      approvalStore,
      backend: createRuntimeBackend(),
      commandRunner: async (cmd: string, args: string[]) => {
        if (cmd === "gh" && args[0] === "search") {
          return {
            stdout: JSON.stringify([
              { fullName: "open/allowed-mit", license: { spdx_id: "MIT" } },
              { fullName: "open/unlisted-mit", license: { spdx_id: "MIT" } },
            ]),
            stderr: "",
          };
        }
        if (cmd === "gh" && args[0] === "repo" && args[1] === "fork") {
          forkCalls += 1;
        }
        if (cmd === "node") {
          nodeCalls += 1;
        }
        return { stdout: "", stderr: "" };
      },
    };

    // 1. Missing approval token fails with zero forks and zero file writes
    const noTokenRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/allowed-mit"],
        execute: true,
      },
      ctx,
    );
    assert.equal(noTokenRes.ok, false);
    assert.equal((noTokenRes.data as { errorCode: string }).errorCode, "APPROVAL_REQUIRED");
    assert.equal(forkCalls, 0);
    assert.equal(nodeCalls, 0);
    await assert.rejects(access(outDirA));

    // 2. Phase 1 dry-run issues a single-use token bound to exact repos & outDir
    const dryRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/allowed-mit"],
        execute: false,
      },
      ctx,
    );
    const approval = (dryRes.data as { approval: { token: string; planHash: string; ttlMs: number } }).approval;
    assert.ok(approval.token.startsWith("sup_apr_"));
    assert.ok(approval.planHash.length === 64);
    assert.ok(approval.ttlMs <= MAX_APPROVAL_TTL_MS);

    // 3. Mismatched outDir fails with APPROVAL_MISMATCH
    const mismatchOutRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirB,
        allowlist: ["open/allowed-mit"],
        execute: true,
        approvalToken: approval.token,
      },
      ctx,
    );
    assert.equal(mismatchOutRes.ok, false);
    assert.equal((mismatchOutRes.data as { errorCode: string }).errorCode, "APPROVAL_MISMATCH");
    assert.equal(forkCalls, 0);

    // 4. Mismatched targetRepos fails with APPROVAL_MISMATCH
    const mismatchRepoRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/other-mit"],
        execute: true,
        approvalToken: approval.token,
      },
      ctx,
    );
    assert.equal(mismatchRepoRes.ok, false);
    assert.equal((mismatchRepoRes.data as { errorCode: string }).errorCode, "APPROVAL_MISMATCH");
    assert.equal(forkCalls, 0);

    // 5. Valid Phase 2 execution succeeds once, forks ONLY allowlisted repo (blocking unlisted)
    const execRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/allowed-mit"],
        execute: true,
        approvalToken: approval.token,
      },
      ctx,
    );
    assert.equal(forkCalls, 1, "Only the allowlisted repository may be forked");
    assert.equal(nodeCalls, 1);
    const execData = execRes.data as {
      loops: { discover: { forkTargets: Array<{ repo: string; status: string }> } };
    };
    assert.equal(execData.loops.discover.forkTargets[0].status, "forked-to-superhypersource");
    assert.equal(execData.loops.discover.forkTargets[1].status, "blocked:not-in-allowlist");

    // 6. Reusing the same token fails with APPROVAL_ALREADY_USED
    const reuseRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/allowed-mit"],
        execute: true,
        approvalToken: approval.token,
      },
      ctx,
    );
    assert.equal(reuseRes.ok, false);
    assert.equal((reuseRes.data as { errorCode: string }).errorCode, "APPROVAL_ALREADY_USED");
    assert.equal(forkCalls, 1);

    // 7. Expired token (>10 minutes) fails with APPROVAL_EXPIRED
    const dryRes2 = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/allowed-mit"],
        execute: false,
      },
      ctx,
    );
    const expiringToken = (dryRes2.data as { approval: { token: string } }).approval.token;
    nowMs += MAX_APPROVAL_TTL_MS + 1;

    const expiredRes = await executeCoreTool(
      "super_forge",
      {
        sector: "retail",
        brand: "SafeShop",
        out: outDirA,
        allowlist: ["open/allowed-mit"],
        execute: true,
        approvalToken: expiringToken,
      },
      ctx,
    );
    assert.equal(expiredRes.ok, false);
    assert.equal((expiredRes.data as { errorCode: string }).errorCode, "APPROVAL_EXPIRED");
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("runDiscoverLoop refuses gh repo fork without allowlist and runContainerizeLoop blocks outDir symlink escape before staging", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-forge-direct-guards-"));
  try {
    const workspace = join(tempRoot, "workspace");
    const outside = join(tempRoot, "outside");
    await mkdir(workspace, { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(workspace, "link-out"));

    let forked = false;
    const discoverNoAllowlist = await runDiscoverLoop(
      { sector: "retail", orgRoot: workspace, execute: true },
      async (cmd, args) => {
        if (cmd === "gh" && args[0] === "search") {
          return {
            stdout: JSON.stringify([{ fullName: "open/pos-mit", license: { spdx_id: "MIT" } }]),
            stderr: "",
          };
        }
        if (cmd === "gh" && args[0] === "repo" && args[1] === "fork") {
          forked = true;
        }
        return { stdout: "", stderr: "" };
      },
    );
    assert.equal(forked, false);
    assert.equal(discoverNoAllowlist.ok, false);
    assert.equal(discoverNoAllowlist.forkTargets[0].status, "blocked:allowlist-required");

    await assert.rejects(
      runContainerizeLoop({
        sector: "retail",
        orgRoot: workspace,
        workspaceRoot: workspace,
        outDir: join(workspace, "link-out", "escaped-app"),
        execute: true,
      }),
      /escapes allowed workspace/i,
    );
    const outsideEntries = await readdir(outside);
    assert.equal(outsideEntries.length, 0, "No staging or target folders may be created outside workspace");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("runAssembleLoop checks repostitch availability and invokes real CLI when present without silent stubs", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-forge-assemble-"));
  try {
    const outDir = join(orgRoot, "assembled-app");

    // 1. Without repostitch/bin/repostitch.mjs: explicit unavailable report, zero stub files
    const unavailable = await runAssembleLoop({
      sector: "retail",
      brand: "RealAssemble",
      orgRoot,
      workspaceRoot: orgRoot,
      outDir,
      execute: true,
    });
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.repostitchAvailable, false);
    assert.equal(unavailable.invocationMode, "unavailable");
    await assert.rejects(access(outDir));

    // 2. With repostitch/bin/repostitch.mjs present: invokes real CLI via runner
    const repostitchBinDir = join(orgRoot, "repostitch", "bin");
    await mkdir(repostitchBinDir, { recursive: true });
    await writeFile(join(repostitchBinDir, "repostitch.mjs"), "// mock cli\n", "utf8");

    const calls: Array<{ cmd: string; args: string[] }> = [];
    const available = await runAssembleLoop(
      {
        sector: "retail",
        brand: "RealAssemble",
        orgRoot,
        workspaceRoot: orgRoot,
        outDir,
        execute: true,
      },
      async (cmd, args) => {
        calls.push({ cmd, args });
        return { stdout: "assembled\n", stderr: "" };
      },
    );
    assert.equal(available.ok, true);
    assert.equal(available.repostitchAvailable, true);
    assert.equal(available.invocationMode, "cli");
    assert.equal(available.executed, true);
    assert.equal(available.metric.value, 100);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, "node");
    assert.ok(calls[0].args[0].endsWith("repostitch.mjs"));
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});
