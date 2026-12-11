import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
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

