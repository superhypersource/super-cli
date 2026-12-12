import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

test("runForgePipeline supports Forgejo, GitLab, generic Git fallback, and custom org/host without gh", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-multi-forge-"));
  try {
    // 1. Forgejo REST adapter with custom host and targetOrg
    const forgejoRequests: Array<{ url: string; method: string; auth?: string; body?: string }> = [];
    const forgejoFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      forgejoRequests.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.Authorization,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url.includes("/api/v1/repos/search")) {
        return new Response(
          JSON.stringify({
            data: [
              { full_name: "community/clinic-ui", license: "MIT", stars_count: 42 },
              { full_name: "restricted/gpl-app", license: "GPL-3.0", stars_count: 99 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ full_name: "acme-health/clinic-ui" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const forgejoRes = await runForgePipeline({
      sector: "healthcare",
      orgRoot,
      forge: "forgejo",
      forgeHost: "https://forge.internal.example",
      targetOrg: "acme-health",
      token: "fj-test-token",
      execute: true,
      fetchImpl: forgejoFetch,
    });
    assert.equal(forgejoRes.forge.provider, "forgejo");
    assert.equal(forgejoRes.forge.host, "https://forge.internal.example");
    assert.equal(forgejoRes.forge.targetOrg, "acme-health");
    assert.equal(forgejoRes.stages.discoverAndFork.forkTargets.length, 1);
    assert.equal(forgejoRes.stages.discoverAndFork.forkTargets[0].status, "forked-to-acme-health");
    assert.equal(forgejoRequests[0].auth, "token fj-test-token");
    assert.equal(forgejoRequests[1].method, "POST");
    assert.ok(forgejoRequests[1].body?.includes('"organization":"acme-health"'));

    // 2. GitLab REST adapter with PRIVATE-TOKEN header and custom namespace
    const gitlabRequests: Array<{ url: string; method: string; token?: string; body?: string }> = [];
    const gitlabFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      gitlabRequests.push({
        url,
        method: init?.method ?? "GET",
        token: headers["PRIVATE-TOKEN"],
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url.includes("/api/v4/projects?search=")) {
        return new Response(
          JSON.stringify([
            { path_with_namespace: "open-team/pos-web", license: { key: "apache-2.0" }, star_count: 15 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ path_with_namespace: "my-corp/pos-web" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const gitlabRes = await runForgePipeline({
      sector: "retail",
      orgRoot,
      forge: "gitlab",
      forgeHost: "https://gitlab.corp.local",
      targetOrg: "my-corp",
      token: "gl-test-token",
      execute: true,
      fetchImpl: gitlabFetch,
    });
    assert.equal(gitlabRes.forge.provider, "gitlab");
    assert.equal(gitlabRes.stages.discoverAndFork.forkTargets[0].status, "forked-to-my-corp");
    assert.equal(gitlabRequests[0].token, "gl-test-token");
    assert.ok(gitlabRequests[1].body?.includes('"namespace_path":"my-corp"'));

    // 3. Generic Git clone fallback
    const gitCalls: Array<{ cmd: string; args: string[] }> = [];
    const genericRes = await runForgePipeline(
      {
        sector: "enterprise",
        orgRoot,
        forge: "generic",
        forgeHost: "https://git.airgap.local",
        targetOrg: "internal-team",
        repos: ["https://git.airgap.local/internal-team/erp-core.git"],
        execute: true,
      },
      async (cmd, args) => {
        gitCalls.push({ cmd, args });
        return { stdout: "", stderr: "" };
      },
    );
    assert.equal(genericRes.forge.provider, "generic");
    assert.equal(genericRes.stages.discoverAndFork.forkTargets[0].status, "cloned-local-erp-core");
    assert.ok(gitCalls.some((c) => c.cmd === "git" && c.args[0] === "clone"));

    // 4. CLI arg parsing for --forge, --forge-host, --org
    const parsed = parseCliArgs([
      "forge",
      "--sector",
      "retail",
      "--forge",
      "forgejo",
      "--forge-host",
      "https://codeberg.org",
      "--org",
      "my-team",
    ]);
    assert.equal(parsed.forge, "forgejo");
    assert.equal(parsed.forgeHost, "https://codeberg.org");
    assert.equal(parsed.org, "my-team");
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});
