import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.ts";
import {
  filterPermissiveRepos,
  findSectorBlueprint,
  runForgePipeline,
} from "../src/core/forge.ts";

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
  const orgRoot = resolve(import.meta.dirname, "../..");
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
});

test("CLI forge and verify commands emit valid JSON reports", async () => {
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

  const repoRoot = resolve(import.meta.dirname, "..");
  const out: string[] = [];
  const code = await runCli(["forge", "--sector", "healthcare", "--brand", "CarePlus", "--json"], {
    cwd: repoRoot,
    stdout: (line) => out.push(line),
    stderr: () => {},
  });
  assert.equal(code, 0);
  const payload = JSON.parse(out.join("\n"));
  assert.equal(payload.ok, true);
  assert.equal(payload.data.sector.id, "healthcare");
  assert.equal(payload.data.verification.doctor.healthy, true);
});
