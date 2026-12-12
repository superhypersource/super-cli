import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.ts";
import {
  filterPermissiveRepos,
  findSectorBlueprint,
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
    assert.equal(typeof dry.confirmationToken, "string");
    assert.ok((dry.confirmationToken ?? "").length >= 32);

    const coachingDry = await runForgePipeline({
      sector: "coaching",
      brand: "Apex Academy",
      orgRoot,
      execute: false,
    });
    assert.ok(coachingDry.confirmationToken);

    const calls: Array<{ cmd: string; args: string[] }> = [];
    const executed = await runForgePipeline(
      {
        sector: "coaching",
        brand: "Apex Academy",
        orgRoot,
        execute: true,
        confirmationToken: coachingDry.confirmationToken,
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

    const dryForFail = await runForgePipeline({
      sector: "healthcare",
      brand: "CarePlus",
      outDir: targetOutDir,
      orgRoot,
      execute: false,
    });
    await assert.rejects(
      runForgePipeline(
        {
          sector: "healthcare",
          brand: "CarePlus",
          outDir: targetOutDir,
          orgRoot,
          execute: true,
          confirmationToken: dryForFail.confirmationToken,
        },
        failingRunner,
      ),
      /gh repo fork failed/,
    );

    // targetOutDir must not exist and no staging directories should be left behind
    await assert.rejects(access(targetOutDir));
    const entries = await readdir(orgRoot);
    assert.equal(entries.some((e) => e.startsWith(".super-forge-stage-")), false);

    // super_forge must return ok: false when Stage 1 fails
    const dryToolRes = await executeCoreTool(
      "super_forge",
      {
        sector: "healthcare",
        brand: "CarePlus",
        out: targetOutDir,
        execute: false,
      },
      {
        cwd: join(orgRoot, "super-cli"),
        allowedBaseDir: orgRoot,
        backend: createRuntimeBackend(),
        commandRunner: failingRunner,
      },
    );
    const dryToolToken = (dryToolRes.data as { confirmationToken?: string }).confirmationToken;
    assert.ok(dryToolToken);

    const toolResult = await executeCoreTool(
      "super_forge",
      {
        sector: "healthcare",
        brand: "CarePlus",
        out: targetOutDir,
        execute: true,
        confirmationToken: dryToolToken,
      },
      {
        cwd: join(orgRoot, "super-cli"),
        allowedBaseDir: orgRoot,
        backend: createRuntimeBackend(),
        commandRunner: failingRunner,
      },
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
    const dryStageFail = await runForgePipeline({
      sector: "retail",
      brand: "Gupta Kirana",
      outDir: targetOutDir,
      orgRoot,
      execute: false,
    });
    await assert.rejects(
      runForgePipeline(
        {
          sector: "retail",
          brand: "Gupta Kirana",
          outDir: targetOutDir,
          orgRoot,
          execute: true,
          confirmationToken: dryStageFail.confirmationToken,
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
    const dryStageOk = await runForgePipeline({
      sector: "retail",
      brand: "Gupta Kirana",
      outDir: targetOutDir,
      orgRoot,
      execute: false,
    });
    const capturedCalls: Array<{ cmd: string; args: string[] }> = [];
    const report = await runForgePipeline(
      {
        sector: "retail",
        brand: "Gupta Kirana",
        outDir: targetOutDir,
        orgRoot,
        execute: true,
        confirmationToken: dryStageOk.confirmationToken,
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

    const manifest = JSON.parse(await readFile(join(targetOutDir, "repostitch.forge.json"), "utf8"));
    assert.equal(manifest.productName, "Gupta Kirana");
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

    const dryHardening = await runForgePipeline({
      sector: "retail",
      query: maliciousQuery,
      brand: maliciousBrand,
      outDir,
      orgRoot,
      execute: false,
    });
    await runForgePipeline(
      {
        sector: "retail",
        query: maliciousQuery,
        brand: maliciousBrand,
        outDir,
        orgRoot,
        execute: true,
        confirmationToken: dryHardening.confirmationToken,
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

    const drySymlink = await runForgePipeline({
      sector: "retail",
      brand: "SafeBrand",
      outDir,
      orgRoot,
      execute: false,
    });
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
            confirmationToken: drySymlink.confirmationToken,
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

    // Read-only path tools (super_doctor, super_secret_scan, super_verify) also enforce workspace boundaries
    for (const toolName of ["super_doctor", "super_secret_scan", "super_verify"]) {
      await assert.rejects(
        executeCoreTool(toolName, { path: "../outside" }, ctx),
        /escapes allowed workspace/i,
      );
      await assert.rejects(
        executeCoreTool(toolName, { path: "escape-link" }, ctx),
        /escapes allowed workspace/i,
      );
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("super_forge with execute: true requires a matching single-use dry-run confirmation token", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-forge-token-"));
  try {
    const repoDir = join(tempRoot, "super-cli");
    await seedRepoFixture(repoDir, { mcpEntry: "src/mcp/server.ts" });

    let runnerCalls = 0;
    const mockRunner = async (cmd: string, args: string[]) => {
      runnerCalls += 1;
      if (cmd === "gh" && args[0] === "search") {
        return {
          stdout: JSON.stringify([{ fullName: "open/pos-mit", license: { spdx_id: "MIT" } }]),
          stderr: "",
        };
      }
      return { stdout: "", stderr: "" };
    };

    const ctx = {
      cwd: repoDir,
      backend: createRuntimeBackend(),
      commandRunner: mockRunner,
    };

    // 1. Missing token fails without running gh or node
    const missingTokenRes = await executeCoreTool(
      "super_forge",
      { sector: "retail", brand: "TokenBrand", execute: true },
      ctx,
    );
    assert.equal(missingTokenRes.ok, false);
    assert.match(missingTokenRes.summary, /confirmation token/i);
    assert.equal(runnerCalls, 0);

    // 2. Forged token fails without running gh or node
    const forgedTokenRes = await executeCoreTool(
      "super_forge",
      { sector: "retail", brand: "TokenBrand", execute: true, confirmationToken: "forged-token" },
      ctx,
    );
    assert.equal(forgedTokenRes.ok, false);
    assert.match(forgedTokenRes.summary, /confirmation token/i);
    assert.equal(runnerCalls, 0);

    // 3. Dry-run issues a confirmation token
    const dryRes = await executeCoreTool(
      "super_forge",
      { sector: "retail", brand: "TokenBrand", execute: false },
      ctx,
    );
    assert.equal(dryRes.ok, true);
    const token = (dryRes.data as { confirmationToken?: string }).confirmationToken;
    assert.equal(typeof token, "string");
    assert.ok((token ?? "").length >= 32);
    assert.equal(runnerCalls, 0);

    // 4. Token fails if plan parameters differ (e.g. brand changed)
    const mismatchedRes = await executeCoreTool(
      "super_forge",
      { sector: "retail", brand: "DifferentBrand", execute: true, confirmationToken: token },
      ctx,
    );
    assert.equal(mismatchedRes.ok, false);
    assert.match(mismatchedRes.summary, /does not match/i);
    assert.equal(runnerCalls, 0);

    // 5. Token succeeds once for exact matching parameters
    const executedRes = await executeCoreTool(
      "super_forge",
      { sector: "retail", brand: "TokenBrand", execute: true, confirmationToken: token },
      ctx,
    );
    assert.equal(executedRes.ok, true);
    assert.equal((executedRes.data as { mode: string }).mode, "executed");
    assert.ok(runnerCalls > 0);

    // 6. Replaying the same token fails (strictly single-use)
    const callsAfterFirst = runnerCalls;
    const replayRes = await executeCoreTool(
      "super_forge",
      { sector: "retail", brand: "TokenBrand", execute: true, confirmationToken: token },
      ctx,
    );
    assert.equal(replayRes.ok, false);
    assert.match(replayRes.summary, /already-used|invalid/i);
    assert.equal(runnerCalls, callsAfterFirst);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
