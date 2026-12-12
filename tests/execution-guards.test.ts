import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  defaultCommandRunner,
  FORGE_CHECKPOINT_FILE,
  runForgePipeline,
} from "../src/core/forge.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { executeCoreTool, resolveActiveRepoRoot } from "../src/core/tools.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";

test("defaultCommandRunner aborts a hanging command at timeout and returns timed_out", async () => {
  const started = Date.now();
  const res = await defaultCommandRunner(
    process.execPath,
    ["-e", "setTimeout(() => {}, 30000)"],
    process.cwd(),
    { timeoutMs: 120 },
  );
  const elapsed = Date.now() - started;
  assert.equal(res.terminationReason, "timed_out");
  assert.ok(elapsed < 5000, `Expected quick timeout, took ${elapsed}ms`);
});

test("defaultCommandRunner honors AbortSignal and maxBuffer budgets", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("user cancelled")), 60);
  const abortedRes = await defaultCommandRunner(
    process.execPath,
    ["-e", "setTimeout(() => {}, 30000)"],
    process.cwd(),
    { timeoutMs: 10_000, signal: controller.signal },
  );
  assert.equal(abortedRes.terminationReason, "aborted");

  const bufferRes = await defaultCommandRunner(
    process.execPath,
    ["-e", "process.stdout.write('x'.repeat(8192))"],
    process.cwd(),
    { timeoutMs: 5_000, maxBuffer: 256 },
  );
  assert.equal(bufferRes.terminationReason, "budget_exceeded");
});

test("runForgePipeline writes stage checkpoint on timeout and resumes from last completed stage", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-forge-resume-"));
  const targetOutDir = join(orgRoot, "forged-resumable");
  try {
    await mkdir(join(orgRoot, "devstack-box", "bin"), { recursive: true });
    await writeFile(join(orgRoot, "devstack-box", "bin", "devstack.js"), "// mock\n", "utf8");

    const firstRunCalls: string[] = [];
    const timedOutReport = await runForgePipeline(
      {
        sector: "retail",
        brand: "Resumable Mart",
        outDir: targetOutDir,
        orgRoot,
        execute: true,
        budget: { timeoutMs: 500 },
      },
      async (cmd, args) => {
        firstRunCalls.push(`${cmd}:${args[0]}`);
        if (cmd === "gh" && args[0] === "search") {
          return {
            stdout: JSON.stringify([{ fullName: "open/pos-mit", license: { spdx_id: "MIT" } }]),
            stderr: "",
            terminationReason: "completed",
          };
        }
        if (cmd === "gh" && args[0] === "repo") {
          return { stdout: "", stderr: "", terminationReason: "completed" };
        }
        // Simulate Stage 3 devstack-box timing out
        return {
          stdout: "",
          stderr: "",
          terminationReason: "timed_out",
          error: "devstack-box timed out after 500ms",
        };
      },
    );

    assert.equal(timedOutReport.terminationReason, "timed_out");
    assert.equal(timedOutReport.stages.containerize.executed, false);
    assert.ok(timedOutReport.checkpointPath);

    const checkpoint = JSON.parse(
      await readFile(join(targetOutDir, FORGE_CHECKPOINT_FILE), "utf8"),
    ) as {
      completedStages: string[];
      terminationReason: string;
      discoverAndFork: { forkTargets: Array<{ repo: string }> };
    };
    assert.deepEqual(checkpoint.completedStages, ["discoverAndFork"]);
    assert.equal(checkpoint.terminationReason, "timed_out");
    assert.equal(checkpoint.discoverAndFork.forkTargets[0]?.repo, "open/pos-mit");

    // Resume from checkpoint: Stage 1 (gh search / gh repo fork) must be skipped
    const resumeCalls: string[] = [];
    const resumedReport = await runForgePipeline(
      {
        sector: "retail",
        brand: "Resumable Mart",
        outDir: targetOutDir,
        orgRoot,
        execute: true,
        resume: true,
      },
      async (cmd, args) => {
        resumeCalls.push(`${cmd}:${args[0]}`);
        return { stdout: "", stderr: "", terminationReason: "completed" };
      },
    );

    assert.equal(resumedReport.terminationReason, "completed");
    assert.equal(resumedReport.resumedFromStage, "stitchAssembly");
    assert.equal(resumedReport.stages.containerize.executed, true);
    assert.equal(resumedReport.stages.discoverAndFork.forkTargets[0]?.repo, "open/pos-mit");
    assert.equal(
      resumeCalls.some((c) => c.startsWith("gh:")),
      false,
      "Resumed pipeline must skip already-completed discoverAndFork stage",
    );
    assert.equal(
      resumeCalls.some((c) => c.startsWith("node:")),
      true,
      "Resumed pipeline must execute Stage 3 containerize",
    );

    const finalCheckpoint = JSON.parse(
      await readFile(join(targetOutDir, FORGE_CHECKPOINT_FILE), "utf8"),
    ) as { completedStages: string[]; terminationReason: string };
    assert.deepEqual(finalCheckpoint.completedStages, [
      "discoverAndFork",
      "stitchAssembly",
      "containerize",
    ]);
    assert.equal(finalCheckpoint.terminationReason, "completed");
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("scanSecrets stops at maxDepth and maxFiles caps and marks report as truncated", async () => {
  const root = await mkdtemp(join(tmpdir(), "super-cli-scan-bounds-"));
  try {
    // Deep tree: root/d1/d2/d3/deep.txt
    const deepDir = join(root, "d1", "d2", "d3");
    await mkdir(deepDir, { recursive: true });
    await writeFile(join(root, "root.txt"), "hello\n", "utf8");
    await writeFile(join(root, "d1", "lvl1.txt"), "hello\n", "utf8");
    await writeFile(join(deepDir, "deep.txt"), "hello\n", "utf8");

    const backend = createRuntimeBackend();
    const depthBounded = await backend.scanSecrets(root, { maxDepth: 1 });
    assert.equal(depthBounded.truncated, true);
    assert.equal(depthBounded.terminationReason, "budget_exceeded");
    assert.equal(depthBounded.filesScanned, 2);

    // Wide file count tree
    const wideDir = await mkdtemp(join(tmpdir(), "super-cli-scan-wide-"));
    try {
      for (let i = 0; i < 12; i += 1) {
        await writeFile(join(wideDir, `file-${i}.txt`), `content-${i}\n`, "utf8");
      }
      const fileBounded = await backend.scanSecrets(wideDir, { maxFiles: 5 });
      assert.equal(fileBounded.truncated, true);
      assert.equal(fileBounded.terminationReason, "budget_exceeded");
      assert.equal(fileBounded.filesScanned, 5);

      // Unbounded scan completes cleanly
      const fullScan = await backend.scanSecrets(wideDir, { maxFiles: 50, maxDepth: 5 });
      assert.equal(fullScan.truncated, false);
      assert.equal(fullScan.terminationReason, "completed");
      assert.equal(fullScan.filesScanned, 12);
    } finally {
      await rm(wideDir, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveActiveRepoRoot stops after maxClimb parent directory limit", async () => {
  const root = await mkdtemp(join(tmpdir(), "super-cli-climb-"));
  try {
    await writeFile(join(root, "package.json"), "{}\n", "utf8");
    const nested = join(root, "a", "b", "c", "d", "e");
    await mkdir(nested, { recursive: true });

    // Root is 5 levels up; maxClimb of 2 stops before reaching it
    const capped = await resolveActiveRepoRoot(nested, 2);
    assert.equal(capped, resolve(nested));

    // With maxClimb >= 5 it finds the repo root
    const found = await resolveActiveRepoRoot(nested, 5);
    assert.equal(found, resolve(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("super_verify enforces shared timeout signal and returns timed_out terminationReason", async () => {
  const baseBackend = createRuntimeBackend();
  const repoRoot = resolve(import.meta.dirname, "..");

  const hangingBackend = {
    id: baseBackend.id,
    getInfo: (cwd: string) => baseBackend.getInfo(cwd),
    scanSecrets: (_targetDir: string, options?: { signal?: AbortSignal }) =>
      new Promise<Awaited<ReturnType<typeof baseBackend.scanSecrets>>>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("never reached")), 10_000);
        timer.unref();
        options?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(options.signal?.reason ?? new Error("aborted"));
          },
          { once: true },
        );
      }),
  };

  const res = await executeCoreTool(
    "super_verify",
    { path: repoRoot, timeoutMs: 80 },
    { cwd: repoRoot, backend: hangingBackend },
  );
  assert.equal(res.ok, false);
  const data = res.data as { terminationReason: string; error?: string };
  assert.equal(data.terminationReason, "timed_out");
  assert.match(res.summary, /TIMED_OUT/);
});

test("super_mesh live-probes a custom sibling MCP server, discovers its tools, and closes the child process", async () => {
  const tempOrg = await mkdtemp(join(tmpdir(), "super-cli-mesh-sibling-"));
  const pidFile = join(tempOrg, "child.pid");
  try {
    const siblingDir = join(tempOrg, "sibling-demo");
    await mkdir(join(siblingDir, "src", "mcp"), { recursive: true });
    await writeFile(
      join(siblingDir, "src", "mcp", "server.ts"),
      `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), "utf8");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {}, logging: {} },
        serverInfo: { name: "sibling-demo", version: "0.1.0" },
      },
    }) + "\\n");
  } else if (msg.method === "ping") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: [{ name: "sibling_hello", description: "Hello from sibling" }] },
    }) + "\\n");
  }
});
`,
      "utf8",
    );

    const res = await executeCoreTool(
      "super_mesh",
      { path: tempOrg, probe: true, probeTimeoutMs: 5000 },
      { cwd: tempOrg, backend: createRuntimeBackend() },
    );
    const data = res.data as {
      nodes: Array<{
        name: string;
        mcpReady: boolean;
        mcpProbe?: { attempted: boolean; ok: boolean; tools?: string[] };
      }>;
    };
    const sibling = data.nodes.find((n) => n.name === "sibling-demo");
    assert.ok(sibling);
    assert.equal(sibling.mcpReady, true);
    assert.equal(sibling.mcpProbe?.attempted, true);
    assert.equal(sibling.mcpProbe?.ok, true);
    assert.deepEqual(sibling.mcpProbe?.tools, ["sibling_hello"]);

    // Verify child process was terminated before super_mesh returned
    const childPid = Number((await readFile(pidFile, "utf8")).trim());
    assert.ok(Number.isInteger(childPid) && childPid > 0);
    let alive = true;
    try {
      process.kill(childPid, 0);
    } catch {
      alive = false;
    }
    assert.equal(alive, false, `Expected sibling MCP child process ${childPid} to be closed`);
  } finally {
    await rm(tempOrg, { recursive: true, force: true });
  }
});

test("Mission Control HTML wires view state sync, workspace form syncing, fetch timeouts, and per-flow abort guards", () => {
  const html = renderMissionControlHtml("/tmp/workspace", { mode: "live", csrfToken: "a".repeat(64) });
  assert.ok(html.includes("VIEW_STATE_STORAGE_KEY"));
  assert.ok(html.includes("persistViewState"));
  assert.ok(html.includes("restoreViewState"));
  assert.ok(html.includes("syncWorkspacePathToForms"));
  assert.ok(html.includes("userEditedPathByTool"));
  assert.ok(html.includes("createTimeoutFetchSignal"));
  assert.ok(html.includes("beginAsyncFlow('sendMcp')"));
  assert.ok(html.includes("beginAsyncFlow('loadResourcesList')"));
  assert.ok(html.includes("beginAsyncFlow('readResource')"));
  assert.ok(html.includes("beginAsyncFlow('refreshOverview')"));
  assert.ok(html.includes("beginAsyncFlow('runCliTab')"));
});
