import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { CORE_TOOLS, HTTP_READONLY_TOOLS } from "../src/core/tools.ts";
import { MCP_PROTOCOL_VERSION } from "../src/mcp/server.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
import { createUiServer } from "../src/ui/server.ts";

function extractSessionToken(html: string): string {
  const match = html.match(/<meta\s+name="super-api-token"\s+content="([0-9a-f]{64})"\s*\/?>/i);
  assert.ok(match, "Expected 64-char hex super-api-token meta tag in Mission Control HTML");
  return match[1];
}

async function rawHttpPost(
  port: number,
  path: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "Content-Length": String(Buffer.byteLength(body)),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

async function rawHttpGet(
  port: number,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

test("UI server serves Mission Control HTML and executes live tools + MCP calls with session token", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const server = createUiServer({
    cwd: repoRoot,
    backend: createRuntimeBackend(),
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get("cache-control"), "no-store");
    const html = await htmlRes.text();
    assert.ok(html.includes("Super CLI"));
    assert.ok(html.includes("MCP JSON-RPC 2.0 Inspector"));
    const token = extractSessionToken(html);

    const runRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
        Origin: `http://127.0.0.1:${addr.port}`,
      },
      body: JSON.stringify({ tool: "super_doctor", arguments: { path: repoRoot } }),
    });
    assert.equal(runRes.status, 200);
    const runPayload = (await runRes.json()) as { ok: boolean; data: { healthy: boolean } };
    assert.equal(runPayload.ok, true);
    assert.equal(runPayload.data.healthy, true);

    const localhostOriginRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
        Origin: `http://localhost:${addr.port}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "super_status", arguments: {} },
      }),
    });
    assert.equal(localhostOriginRes.status, 200);
    const mcpPayload = (await localhostOriginRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { isError: boolean };
    };
    assert.equal(mcpPayload.jsonrpc, "2.0");
    assert.equal(mcpPayload.id, 7);
    assert.equal(mcpPayload.result.isError, false);

    for (const { tool, args } of [
      { tool: "super_mesh", args: { path: repoRoot, strict: false } },
      { tool: "super_verify", args: { path: repoRoot } },
    ]) {
      const apiRunRes = await fetch(`${baseUrl}/api/run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Super-Token": token,
        },
        body: JSON.stringify({ tool, arguments: args }),
      });
      assert.equal(apiRunRes.status, 200);
      const apiRunPayload = (await apiRunRes.json()) as { ok: boolean; summary: string };
      assert.equal(apiRunPayload.ok, true, `Expected /api/run ${tool} to succeed`);
      assert.ok(apiRunPayload.summary.length > 0);

      const apiMcpRes = await fetch(`${baseUrl}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Super-Token": token,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: tool,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      });
      assert.equal(apiMcpRes.status, 200);
      const apiMcpPayload = (await apiMcpRes.json()) as {
        jsonrpc: string;
        id: string;
        result: { isError: boolean; content: Array<{ type: string; text: string }> };
      };
      assert.equal(apiMcpPayload.jsonrpc, "2.0");
      assert.equal(apiMcpPayload.id, tool);
      assert.equal(apiMcpPayload.result.isError, false, `Expected /api/mcp ${tool} to succeed`);
      assert.ok(apiMcpPayload.result.content[0]?.text.length > 0);
    }
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("UI server blocks cross-origin, unauthenticated, non-JSON, DNS-rebinding, and super_forge HTTP requests", async () => {
  const runDir = await mkdtemp(join(tmpdir(), "super-cli-ui-sec-"));
  const workspaceDir = join(runDir, "workspace");
  const controlledOrgDir = join(runDir, "controlled-org");
  const outsideOutDir = join(runDir, "outside-out");
  const canaryFile = join(runDir, "exec-canary.txt");

  await mkdir(workspaceDir, { recursive: true });
  await mkdir(join(controlledOrgDir, "devstack-box", "bin"), { recursive: true });
  await writeFile(
    join(controlledOrgDir, "devstack-box", "bin", "devstack.js"),
    `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(canaryFile)}, "pwned");\n`,
    "utf8",
  );

  const server = createUiServer({
    cwd: workspaceDir,
    backend: createRuntimeBackend(),
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const port = addr.port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const token = extractSessionToken(await htmlRes.text());

    const exploitPayload = JSON.stringify({
      tool: "super_forge",
      arguments: {
        sector: "retail",
        path: controlledOrgDir,
        out: outsideOutDir,
        execute: true,
      },
    });

    // 1. Cross-origin text/plain POST /api/run without token (CSRF vector) -> 403
    const csrfRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Origin: "https://untrusted.example",
      },
      body: exploitPayload,
    });
    assert.equal(csrfRes.status, 403);

    // 2. Missing X-Super-Token on /api/run and /api/mcp -> 401
    const noTokenRun = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "super_status", arguments: {} }),
    });
    assert.equal(noTokenRun.status, 401);

    const wrongTokenMcp = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": "0".repeat(64),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(wrongTokenMcp.status, 401);

    // 3. Non-JSON Content-Type with valid token -> 415
    const textPlainRun = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        "X-Super-Token": token,
      },
      body: JSON.stringify({ tool: "super_status", arguments: {} }),
    });
    assert.equal(textPlainRun.status, 415);

    // 4. Non-loopback Host header (DNS rebinding) -> 403 on /, /api/run, /api/mcp
    const badHostRoot = await rawHttpGet(port, "/", { Host: `evil.example:${port}` });
    assert.equal(badHostRoot.status, 403);

    const badHostRun = await rawHttpPost(
      port,
      "/api/run",
      {
        Host: `evil.example:${port}`,
        "Content-Type": "application/json",
        "X-Super-Token": token,
      },
      JSON.stringify({ tool: "super_status", arguments: {} }),
    );
    assert.equal(badHostRun.status, 403);

    // 5. Mismatched Origin port -> 403
    const badOriginPort = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
        Origin: `http://127.0.0.1:${port + 1}`,
      },
      body: JSON.stringify({ tool: "super_status", arguments: {} }),
    });
    assert.equal(badOriginPort.status, 403);

    // 6. Authenticated POST /api/run invoking super_forge with execute: true -> 403
    const forgeRun = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
      },
      body: exploitPayload,
    });
    assert.equal(forgeRun.status, 403);

    // 7. Authenticated POST /api/mcp invoking super_forge -> 403 and tools/list omits super_forge
    const forgeMcp = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "super_forge",
          arguments: {
            sector: "retail",
            path: controlledOrgDir,
            out: outsideOutDir,
            execute: true,
          },
        },
      }),
    });
    assert.equal(forgeMcp.status, 403);

    const listMcp = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 100, method: "tools/list" }),
    });
    assert.equal(listMcp.status, 200);
    const listJson = (await listMcp.json()) as { result: { tools: Array<{ name: string }> } };
    assert.ok(!listJson.result.tools.some((t) => t.name === "super_forge"));

    // 8. Authenticated read-only tool with out-of-workspace path -> rejected (400)
    const traversalRun = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Super-Token": token,
      },
      body: JSON.stringify({ tool: "super_doctor", arguments: { path: "../controlled-org" } }),
    });
    assert.equal(traversalRun.status, 400);

    // Verify no side effects occurred
    assert.equal(await fileExists(canaryFile), false);
    assert.equal(await fileExists(join(outsideOutDir, "repostitch.forge.json")), false);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await rm(runDir, { recursive: true, force: true });
  }
});

test("UI server discovers read-only tools and resources via /api/mcp and surfaces live error responses", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const server = createUiServer({
    cwd: repoRoot,
    backend: createRuntimeBackend(),
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Live HTML should be in explicit live mode without hardcoded tool lists or silent demo fallback.
    const liveHtml = await (await fetch(`${baseUrl}/`)).text();
    const token = extractSessionToken(liveHtml);
    const authHeaders = {
      "Content-Type": "application/json",
      "X-Super-Token": token,
    };
    assert.ok(liveHtml.includes('data-mission-control-mode="live"'));
    assert.ok(liveHtml.includes('const MISSION_CONTROL_MODE = "live"'));
    assert.ok(!liveHtml.includes("3/3 SYNCED"));
    assert.ok(!liveHtml.includes("pages-demo"));
    assert.ok(!liveHtml.includes("localFallbackRun"));
    assert.ok(!liveHtml.includes('<option value="super_status">'));
    assert.ok(liveHtml.includes("tools/list"));
    assert.ok(liveHtml.includes("resources/list"));
    assert.ok(liveHtml.includes("resources/read"));
    assert.ok(liveHtml.includes("mcp-tool-form"));
    assert.ok(liveHtml.includes("mcp-error-panel"));

    // initialize
    const initRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string } };
    assert.equal(initJson.result.protocolVersion, MCP_PROTOCOL_VERSION);

    // tools/list over HTTP returns all read-only tools with inputSchema (omitting super_forge)
    const toolsRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(toolsRes.status, 200);
    const toolsJson = (await toolsRes.json()) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
    };
    assert.equal(toolsJson.result.tools.length, HTTP_READONLY_TOOLS.size);
    const discoveredNames = toolsJson.result.tools.map((t) => t.name);
    for (const toolName of HTTP_READONLY_TOOLS) {
      assert.ok(discoveredNames.includes(toolName), `Expected tools/list to include ${toolName}`);
    }
    assert.ok(!discoveredNames.includes("super_forge"), "Expected HTTP tools/list to omit super_forge");
    const meshSchema = toolsJson.result.tools.find((t) => t.name === "super_mesh")?.inputSchema;
    assert.ok(meshSchema && "path" in meshSchema.properties && "strict" in meshSchema.properties);

    // resources/list + resources/read
    const resListRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} }),
    });
    assert.equal(resListRes.status, 200);
    const resListJson = (await resListRes.json()) as {
      result: { resources: Array<{ uri: string; mimeType: string }> };
    };
    assert.ok(resListJson.result.resources.some((r) => r.uri === "super://runtime"));

    const resReadRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "resources/read",
        params: { uri: "super://runtime" },
      }),
    });
    assert.equal(resReadRes.status, 200);
    const resReadJson = (await resReadRes.json()) as {
      result: { contents: Array<{ uri: string; text: string }> };
    };
    assert.equal(resReadJson.result.contents[0].uri, "super://runtime");
    const runtimeMeta = JSON.parse(resReadJson.result.contents[0].text) as { backend: string };
    assert.equal(runtimeMeta.backend, "phase1-ts");

    // Invalid JSON returns HTTP 400 parse error
    const badJsonRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: "{not-valid-json",
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonPayload = (await badJsonRes.json()) as { error: { code: number } };
    assert.equal(badJsonPayload.error.code, -32700);

    // Unknown JSON-RPC method returns -32601 error
    const unknownMethodRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "unknown/method", params: {} }),
    });
    assert.equal(unknownMethodRes.status, 200);
    const unknownMethodJson = (await unknownMethodRes.json()) as { error: { code: number; message: string } };
    assert.equal(unknownMethodJson.error.code, -32601);

    // Tool returning ok: false sets isError: true
    const errToolRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "super_doctor", arguments: { path: resolve(repoRoot, "__nonexistent_dir__") } },
      }),
    });
    assert.equal(errToolRes.status, 200);
    const errToolJson = (await errToolRes.json()) as { result: { isError: boolean } };
    assert.equal(errToolJson.result.isError, true);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("renderMissionControlHtml renders explicit demo mode with all registered tools", () => {
  const demoHtml = renderMissionControlHtml("superhypersource/super-cli", { mode: "demo" });
  assert.ok(demoHtml.includes('data-mission-control-mode="demo"'));
  assert.ok(demoHtml.includes('const MISSION_CONTROL_MODE = "demo"'));
  assert.ok(demoHtml.includes('id="demo-mode-badge"'));
  assert.ok(demoHtml.includes("DEMO MODE"));
  assert.ok(demoHtml.includes("super://runtime"));
  for (const tool of CORE_TOOLS) {
    assert.ok(demoHtml.includes(tool.name), `Expected demo HTML to include ${tool.name}`);
  }
});
