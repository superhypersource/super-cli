import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.ts";
import {
  filterPermissiveRepos,
  findSectorBlueprint,
  runForgePipeline,
} from "../src/core/forge.ts";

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
      { sector: "coaching", brand: "Apex Academy", orgRoot, execute: true },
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

test("parseCliArgs parses --org flag for forge", () => {
  const parsed = parseCliArgs([
    "forge",
    "--sector",
    "retail",
    "--org",
    "custom-org",
    "--out",
    "./out/app",
    "--execute",
  ]);
  assert.equal(parsed.command, "forge");
  assert.equal(parsed.org, "custom-org");
  assert.equal(parsed.out, "./out/app");
  assert.equal(parsed.execute, true);
});

test("runForgePipeline uses custom --org, invokes repostitch stitch, and aligns devstackCommand", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-forge-exec-"));
  const outDir = join(orgRoot, "out", "demo-app");
  try {
    const repostitchCli = join(orgRoot, "repostitch", "bin", "repostitch.mjs");
    await mkdir(dirname(repostitchCli), { recursive: true });
    await writeFile(repostitchCli, "// stub cli fixture\n", "utf8");

    // Dry-run must be side-effect free and match planned devstack command
    let dryRunnerCalled = false;
    const dry = await runForgePipeline(
      {
        sector: "retail",
        brand: "MyShop",
        org: "custom-org",
        outDir,
        orgRoot,
        execute: false,
      },
      async () => {
        dryRunnerCalled = true;
        return { stdout: "", stderr: "" };
      },
    );
    assert.equal(dry.ok, true);
    assert.equal(dry.mode, "dry-run");
    assert.equal(dryRunnerCalled, false);
    assert.ok(dry.stages.discoverAndFork.forkTargets[0].forkCommand.includes("--org custom-org"));
    assert.ok(!dry.stages.discoverAndFork.forkTargets[0].forkCommand.includes("superhypersource"));
    assert.ok(dry.stages.containerize.devstackCommand.includes("--pack dukaan-box"));
    assert.ok(!dry.stages.containerize.devstackCommand.includes("--scan"));
    await assert.rejects(() => access(outDir), "Dry-run must not create output directory");

    // Execute mode passes --org custom-org, invokes repostitch stitch, and matches devstackCommand
    const calls: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
    const executed = await runForgePipeline(
      {
        sector: "retail",
        brand: "MyShop",
        org: "custom-org",
        outDir,
        orgRoot,
        execute: true,
      },
      async (cmd, args, cwd) => {
        calls.push({ cmd, args, cwd });
        if (cmd === "gh" && args[0] === "search") {
          return {
            stdout: JSON.stringify([
              { fullName: "acme/pos-mit", license: { spdx_id: "MIT" } },
            ]),
            stderr: "",
          };
        }
        return { stdout: "{}", stderr: "" };
      },
    );

    assert.equal(executed.ok, true);
    assert.equal(executed.mode, "executed");
    assert.equal(executed.org, "custom-org");
    assert.equal(executed.stages.stitchAssembly.executed, true);
    assert.equal(executed.stages.containerize.executed, true);

    const forkCall = calls.find((c) => c.cmd === "gh" && c.args[0] === "repo" && c.args[1] === "fork");
    assert.ok(forkCall, "Expected gh repo fork call");
    assert.deepEqual(forkCall.args, [
      "repo",
      "fork",
      "acme/pos-mit",
      "--org",
      "custom-org",
      "--clone=false",
    ]);

    const stitchCall = calls.find((c) => c.cmd === "node" && c.args[0] === repostitchCli);
    assert.ok(stitchCall, "Expected repostitch CLI invocation");
    assert.equal(stitchCall.args[1], "stitch");
    assert.ok(stitchCall.args.includes("--repo"));
    assert.ok(stitchCall.args.includes("acme/pos-mit"));
    assert.ok(stitchCall.args.includes("--out"));
    assert.ok(stitchCall.args.includes(outDir));

    // Must not write stubbed repostitch.forge.json or .env.example directly
    await assert.rejects(() => access(join(outDir, "repostitch.forge.json")));
    await assert.rejects(() => access(join(outDir, ".env.example")));

    const devstackCli = join(orgRoot, "devstack-box", "bin", "devstack.js");
    const devstackCall = calls.find((c) => c.cmd === "node" && c.args[0] === devstackCli);
    assert.ok(devstackCall, "Expected devstack-box CLI invocation");
    assert.deepEqual(devstackCall.args, [
      devstackCli,
      "--pack",
      "dukaan-box",
      "--brand",
      "MyShop",
      "--name",
      basename(outDir),
      "--out",
      dirname(outDir),
      "--force",
    ]);
    assert.equal(executed.stages.containerize.devstackCommand, dry.stages.containerize.devstackCommand);
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("runForgePipeline omits --org when unspecified and surfaces structured repostitch errors", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-forge-err-"));
  const outDir = join(orgRoot, "out", "demo-app");
  try {
    // 1. Missing repostitch CLI surfaces REPOSTITCH_NOT_FOUND
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const missingRes = await runForgePipeline(
      { sector: "retail", outDir, orgRoot, execute: true },
      async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "gh" && args[0] === "search") {
          return {
            stdout: JSON.stringify([{ fullName: "acme/pos-mit", license: { spdx_id: "MIT" } }]),
            stderr: "",
          };
        }
        return { stdout: "", stderr: "" };
      },
    );

    const forkCall = calls.find((c) => c.cmd === "gh" && c.args[0] === "repo" && c.args[1] === "fork");
    assert.ok(forkCall);
    assert.ok(!forkCall.args.includes("--org"), "Should omit --org when org is not provided");
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.stages.stitchAssembly.executed, false);
    assert.equal(missingRes.stages.stitchAssembly.error?.code, "REPOSTITCH_NOT_FOUND");
    assert.equal(missingRes.stages.containerize.executed, false);

    // 2. Failing repostitch CLI surfaces REPOSTITCH_EXECUTION_FAILED
    const repostitchCli = join(orgRoot, "repostitch", "bin", "repostitch.mjs");
    await mkdir(dirname(repostitchCli), { recursive: true });
    await writeFile(repostitchCli, "// stub\n", "utf8");

    const failRes = await runForgePipeline(
      { sector: "retail", outDir, orgRoot, execute: true },
      async (cmd, args) => {
        if (cmd === "gh") return { stdout: "[]", stderr: "" };
        if (cmd === "node" && args[0] === repostitchCli) {
          throw new Error("repostitch API unreachable");
        }
        return { stdout: "", stderr: "" };
      },
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.stages.stitchAssembly.executed, false);
    assert.equal(failRes.stages.stitchAssembly.error?.code, "REPOSTITCH_EXECUTION_FAILED");
    assert.ok(failRes.stages.stitchAssembly.error?.message.includes("repostitch API unreachable"));
    assert.equal(failRes.stages.containerize.executed, false);
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});
