import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, "..");

async function runNodeProbe<T>(script: string): Promise<T> {
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: repoRoot },
  );
  assert.equal(stderr, "", `Unexpected stderr from probe: ${stderr}`);
  return JSON.parse(stdout.trim()) as T;
}

test("core CLI commands do not eagerly load @modelcontextprotocol/sdk, MCP server, or web UI modules", async () => {
  const cliSource = await readFile(resolve(repoRoot, "src/cli.ts"), "utf8");
  assert.doesNotMatch(
    cliSource,
    /^\s*import\s+[\s\S]*?from\s+["']\.\/mcp\/server\.ts["']/m,
    "src/cli.ts must not statically import ./mcp/server.ts",
  );
  assert.doesNotMatch(
    cliSource,
    /^\s*import\s+[\s\S]*?from\s+["']\.\/ui\/server\.ts["']/m,
    "src/cli.ts must not statically import ./ui/server.ts",
  );

  const probeResult = await runNodeProbe<{
    versionExit: number;
    statusExit: number;
    helpExit: number;
    loadedModules: string[];
  }>(`
    import { registerHooks } from "node:module";

    const loaded = [];
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        loaded.push(specifier);
        if (resolved.url) loaded.push(resolved.url);
        return resolved;
      },
    });

    const { runCli } = await import("./src/cli.ts");
    const silentIo = { cwd: process.cwd(), stdout: () => {}, stderr: () => {} };
    const versionExit = await runCli(["--version"], silentIo);
    const statusExit = await runCli(["status", "--json"], silentIo);
    const helpExit = await runCli(["--help"], silentIo);

    process.stdout.write(JSON.stringify({
      versionExit,
      statusExit,
      helpExit,
      loadedModules: loaded,
    }));
  `);

  assert.equal(probeResult.versionExit, 0);
  assert.equal(probeResult.statusExit, 0);
  assert.equal(probeResult.helpExit, 0);

  const forbiddenPatterns = [
    "@modelcontextprotocol/sdk",
    "src/mcp/server.ts",
    "src/ui/server.ts",
    "src/ui/dashboard.ts",
  ];
  for (const pattern of forbiddenPatterns) {
    const matched = probeResult.loadedModules.find((entry) => entry.includes(pattern));
    assert.equal(
      matched,
      undefined,
      `Expected core CLI execution not to load "${pattern}", but saw: ${matched}`,
    );
  }
});

test("MCP server skips UI modules and compiles AJV tool validators lazily on first tools/call", async () => {
  const probeResult = await runNodeProbe<{
    loadedModules: string[];
    afterImport: number;
    afterHandshake: number;
    afterFirstCall: number;
    afterRepeatCall: number;
    afterInvalidCall: number;
    invalidErrorCode: number | null;
    invalidErrorMessage: string | null;
  }>(`
    import { registerHooks } from "node:module";
    import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

    const loaded = [];
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        loaded.push(specifier);
        if (resolved.url) loaded.push(resolved.url);
        return resolved;
      },
    });

    let getValidatorCalls = 0;
    const originalGetValidator = AjvJsonSchemaValidator.prototype.getValidator;
    AjvJsonSchemaValidator.prototype.getValidator = function (...args) {
      getValidatorCalls += 1;
      return originalGetValidator.apply(this, args);
    };

    const { createRuntimeBackend } = await import("./src/core/runtime.ts");
    const { handleMcpMessage } = await import("./src/mcp/server.ts");
    const afterImport = getValidatorCalls;

    const ctx = { cwd: process.cwd(), backend: createRuntimeBackend() };
    await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" }, ctx);
    await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "ping" }, ctx);
    await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" }, ctx);
    const afterHandshake = getValidatorCalls;

    const firstRes = await handleMcpMessage(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "super_status", arguments: {} } },
      ctx,
    );
    if (!firstRes || "error" in firstRes) {
      throw new Error("Expected super_status tools/call to succeed");
    }
    const afterFirstCall = getValidatorCalls;

    await handleMcpMessage(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "super_status", arguments: {} } },
      ctx,
    );
    const afterRepeatCall = getValidatorCalls;

    const invalidRes = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "super_doctor", arguments: { path: 12345 } },
      },
      ctx,
    );
    const afterInvalidCall = getValidatorCalls;

    process.stdout.write(JSON.stringify({
      loadedModules: loaded,
      afterImport,
      afterHandshake,
      afterFirstCall,
      afterRepeatCall,
      afterInvalidCall,
      invalidErrorCode: invalidRes?.error?.code ?? null,
      invalidErrorMessage: invalidRes?.error?.message ?? null,
    }));
  `);

  assert.equal(probeResult.afterImport, 0, "AJV validators must not compile at import time");
  assert.equal(
    probeResult.afterHandshake,
    0,
    "AJV validators must not compile during initialize, ping, or tools/list",
  );
  assert.equal(
    probeResult.afterFirstCall,
    1,
    "First tools/call for super_status should compile exactly one validator",
  );
  assert.equal(
    probeResult.afterRepeatCall,
    1,
    "Repeated tools/call for super_status should reuse cached validator",
  );
  assert.equal(
    probeResult.afterInvalidCall,
    2,
    "First tools/call for super_doctor should compile its validator on demand",
  );
  assert.equal(
    probeResult.invalidErrorCode,
    -32602,
    "Invalid tool arguments must still fail with ErrorCode.InvalidParams (-32602)",
  );
  assert.match(probeResult.invalidErrorMessage ?? "", /Invalid arguments for super_doctor/);

  for (const uiPath of ["src/ui/server.ts", "src/ui/dashboard.ts"]) {
    const matched = probeResult.loadedModules.find((entry) => entry.includes(uiPath));
    assert.equal(
      matched,
      undefined,
      `Expected MCP server not to load "${uiPath}", but saw: ${matched}`,
    );
  }
});

test("src/ui/dashboard.ts reads design/tokens.css lazily on first render and caches it", async () => {
  const probeResult = await runNodeProbe<{
    readsAfterImport: number;
    readsAfterFirstRender: number;
    readsAfterSecondRender: number;
    outputsMatch: boolean;
    hasDesignTokens: boolean;
  }>(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";

    let tokenReads = 0;
    const originalReadFileSync = fs.readFileSync;
    fs.readFileSync = function (filePath, ...rest) {
      if (String(filePath).includes("tokens.css")) {
        tokenReads += 1;
      }
      return originalReadFileSync.call(this, filePath, ...rest);
    };
    syncBuiltinESMExports();

    const { renderMissionControlHtml } = await import("./src/ui/dashboard.ts");
    const readsAfterImport = tokenReads;

    const firstHtml = renderMissionControlHtml(process.cwd(), { mode: "live", csrfToken: "test-token" });
    const readsAfterFirstRender = tokenReads;

    const secondHtml = renderMissionControlHtml(process.cwd(), { mode: "live", csrfToken: "test-token" });
    const readsAfterSecondRender = tokenReads;

    process.stdout.write(JSON.stringify({
      readsAfterImport,
      readsAfterFirstRender,
      readsAfterSecondRender,
      outputsMatch: firstHtml === secondHtml,
      hasDesignTokens: firstHtml.includes("--shs-color-surface-void"),
    }));
  `);

  assert.equal(probeResult.readsAfterImport, 0, "tokens.css must not be read at import time");
  assert.equal(probeResult.readsAfterFirstRender, 1, "tokens.css should be read on first render");
  assert.equal(
    probeResult.readsAfterSecondRender,
    1,
    "tokens.css should be cached after first render",
  );
  assert.equal(probeResult.outputsMatch, true);
  assert.equal(probeResult.hasDesignTokens, true);
});
