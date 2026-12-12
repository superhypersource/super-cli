import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import {
  executeCoreTool,
  PathContainmentError,
  resolveContainedPath,
} from "../src/core/tools.ts";
import { handleMcpMessage } from "../src/mcp/server.ts";
import type { ToolContext } from "../src/types.ts";
import { CSRF_HEADER_NAME, createUiServer } from "../src/ui/server.ts";

async function setupContainmentFixture() {
  const baseDir = await mkdtemp(join(tmpdir(), "super-cli-containment-"));
  const workspaceDir = join(baseDir, "workspace");
  const subDir = join(workspaceDir, "packages", "app");
  const outsideDir = join(baseDir, "outside");
  const siblingPrefixDir = join(baseDir, "workspace-evil");
  const symlinkEscape = join(workspaceDir, "escape-link");
  const danglingSymlink = join(workspaceDir, "dangling-link");

  await Promise.all([
    mkdir(subDir, { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
    mkdir(siblingPrefixDir, { recursive: true }),
  ]);

  await Promise.all([
    writeFile(join(outsideDir, ".env"), "SECRET_TOKEN=outside-secret\n", "utf8"),
    writeFile(join(siblingPrefixDir, ".env"), "SECRET_TOKEN=sibling-prefix-secret\n", "utf8"),
    writeFile(join(subDir, "README.md"), "# In-workspace subpackage\n", "utf8"),
    symlink(outsideDir, symlinkEscape),
    symlink(join(baseDir, "does-not-exist-outside"), danglingSymlink),
  ]);

  return {
    baseDir,
    workspaceDir,
    subDir,
    outsideDir,
    siblingPrefixDir,
    symlinkEscape,
    danglingSymlink,
    cleanup: () => rm(baseDir, { recursive: true, force: true }),
  };
}

test("resolveContainedPath allows workspace root, relative subdirs, and non-existent in-workspace output dirs", async () => {
  const fixture = await setupContainmentFixture();
  try {
    const canonicalWorkspace = await realpath(fixture.workspaceDir);
    const canonicalSub = await realpath(fixture.subDir);

    assert.equal(await resolveContainedPath(undefined, fixture.workspaceDir), canonicalWorkspace);
    assert.equal(await resolveContainedPath("", fixture.workspaceDir), canonicalWorkspace);
    assert.equal(await resolveContainedPath(".", fixture.workspaceDir), canonicalWorkspace);
    assert.equal(await resolveContainedPath("packages/app", fixture.workspaceDir), canonicalSub);
    assert.equal(await resolveContainedPath(fixture.subDir, fixture.workspaceDir), canonicalSub);

    const newOut = await resolveContainedPath("dist/forged-out", fixture.workspaceDir, "out");
    assert.equal(newOut, resolve(canonicalWorkspace, "dist", "forged-out"));
  } finally {
    await fixture.cleanup();
  }
});

test("resolveContainedPath rejects traversal, sibling prefix bypass, absolute paths, and symlink escapes", async () => {
  const fixture = await setupContainmentFixture();
  try {
    const disallowedInputs = [
      "../outside",
      "../outside/nonexistent",
      "../workspace-evil",
      fixture.outsideDir,
      fixture.siblingPrefixDir,
      "/etc",
      "escape-link",
      "escape-link/new-subdir",
      "dangling-link",
      "packages/app/../../../outside",
      "valid\u0000../outside",
    ];

    for (const candidate of disallowedInputs) {
      await assert.rejects(
        () => resolveContainedPath(candidate, fixture.workspaceDir),
        (err: unknown) => err instanceof PathContainmentError && err.code === "PATH_CONTAINMENT_ERROR",
        `Expected PathContainmentError for candidate "${candidate}"`,
      );
    }

    await assert.rejects(
      () => resolveContainedPath(12345, fixture.workspaceDir),
      (err: unknown) => err instanceof PathContainmentError,
    );
  } finally {
    await fixture.cleanup();
  }
});

test("all five path-accepting core tools reject out-of-workspace paths before touching the filesystem", async () => {
  const fixture = await setupContainmentFixture();
  try {
    let scanCalls = 0;
    const baseBackend = createRuntimeBackend();
    const ctx: ToolContext = {
      cwd: fixture.workspaceDir,
      backend: {
        id: baseBackend.id,
        getInfo: (cwd) => baseBackend.getInfo(cwd),
        async scanSecrets(targetDir) {
          scanCalls += 1;
          return baseBackend.scanSecrets(targetDir);
        },
      },
    };

    const attackVectors: Array<{ tool: string; args: Record<string, unknown> }> = [
      { tool: "super_doctor", args: { path: "../outside" } },
      { tool: "super_doctor", args: { path: fixture.siblingPrefixDir } },
      { tool: "super_doctor", args: { path: "escape-link" } },
      { tool: "super_secret_scan", args: { path: "../outside" } },
      { tool: "super_secret_scan", args: { path: fixture.outsideDir } },
      { tool: "super_secret_scan", args: { path: "escape-link" } },
      { tool: "super_mesh", args: { path: "../outside" } },
      { tool: "super_mesh", args: { path: fixture.siblingPrefixDir } },
      {
        tool: "super_mesh_run",
        args: { path: "../outside", steps: [{ node: "super-cli", tool: "super_status" }] },
      },
      {
        tool: "super_mesh_run",
        args: { path: "escape-link", steps: [{ node: "super-cli", tool: "super_status" }] },
      },
      { tool: "super_verify", args: { path: "../outside" } },
      { tool: "super_verify", args: { path: ".", orgRoot: "../outside" } },
      { tool: "super_verify", args: { path: ".", orgRoot: "escape-link" } },
      { tool: "super_forge", args: { path: "../outside" } },
      { tool: "super_forge", args: { out: "../outside/forged-escape", execute: true } },
      { tool: "super_forge", args: { out: "escape-link/forged-escape", execute: true } },
    ];

    for (const vector of attackVectors) {
      await assert.rejects(
        () => executeCoreTool(vector.tool, vector.args, ctx),
        (err: unknown) => err instanceof PathContainmentError,
        `Expected ${vector.tool} with ${JSON.stringify(vector.args)} to reject with PathContainmentError`,
      );
    }

    assert.equal(scanCalls, 0, "scanSecrets must not be invoked when containment fails");

    // Verify super_forge did not create the escaped output directory
    await assert.rejects(() => access(join(fixture.outsideDir, "forged-escape")));

    // Verify legitimate in-workspace calls still succeed
    const statusRes = await executeCoreTool("super_status", {}, ctx);
    assert.equal(statusRes.ok, true);

    const scanRes = await executeCoreTool("super_secret_scan", { path: "packages/app" }, ctx);
    assert.equal(scanRes.ok, true);
    assert.equal(scanCalls, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("HTTP POST /api/run and POST /api/mcp reject traversal, sibling prefix, absolute, and symlink escapes", async () => {
  const fixture = await setupContainmentFixture();
  const ctx: ToolContext = {
    cwd: fixture.workspaceDir,
    backend: createRuntimeBackend(),
  };
  const csrfToken = "test-containment-csrf-token";
  const server = createUiServer(ctx, { csrfToken });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const badPaths = [
      "../outside",
      "../workspace-evil",
      fixture.outsideDir,
      "escape-link",
    ];

    for (const badPath of badPaths) {
      // 1. POST /api/run must return HTTP 400 and never leak outside .env
      const runRes = await fetch(`${baseUrl}/api/run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: csrfToken,
        },
        body: JSON.stringify({
          tool: "super_secret_scan",
          arguments: { path: badPath },
        }),
      });
      assert.equal(runRes.status, 400, `Expected HTTP 400 for POST /api/run path="${badPath}"`);
      const runBody = (await runRes.json()) as { ok: boolean; code?: string; error?: string };
      assert.equal(runBody.ok, false);
      assert.equal(runBody.code, "PATH_CONTAINMENT_ERROR");
      assert.ok(!JSON.stringify(runBody).includes("dotenv-file"));

      // 2. POST /api/mcp must return JSON-RPC -32602 error
      const mcpRes = await fetch(`${baseUrl}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: csrfToken,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: {
            name: "super_secret_scan",
            arguments: { path: badPath },
          },
        }),
      });
      assert.equal(mcpRes.status, 200);
      const mcpBody = (await mcpRes.json()) as {
        jsonrpc: string;
        id: number;
        error?: { code: number; message: string; data?: { code?: string } };
      };
      assert.equal(mcpBody.jsonrpc, "2.0");
      assert.equal(mcpBody.id, 99);
      assert.ok(mcpBody.error, `Expected JSON-RPC error for POST /api/mcp path="${badPath}"`);
      assert.equal(mcpBody.error.code, -32602);
      assert.equal(mcpBody.error.data?.code, "PATH_CONTAINMENT_ERROR");
      assert.ok(!JSON.stringify(mcpBody).includes("dotenv-file"));
    }

    // 3. Direct handleMcpMessage check for super_verify orgRoot and super_forge out
    const verifyRes = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: {
          name: "super_verify",
          arguments: { path: ".", orgRoot: "../outside" },
        },
      },
      ctx,
    );
    assert.ok(verifyRes && verifyRes.error);
    assert.equal(verifyRes.error.code, -32602);

    const forgeRes = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: {
          name: "super_forge",
          arguments: { out: "../outside/forged" },
        },
      },
      ctx,
    );
    assert.ok(forgeRes && forgeRes.error);
    assert.equal(forgeRes.error.code, -32602);

    // 4. Legitimate in-workspace subdirectory scan via POST /api/run still succeeds
    const validRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({
        tool: "super_secret_scan",
        arguments: { path: "packages/app" },
      }),
    });
    assert.equal(validRes.status, 200);
    const validBody = (await validRes.json()) as { ok: boolean; data: { filesScanned: number } };
    assert.equal(validBody.ok, true);
    assert.equal(validBody.data.filesScanned, 1);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await fixture.cleanup();
  }
});
