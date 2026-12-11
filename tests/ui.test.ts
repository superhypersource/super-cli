import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { CSRF_HEADER_NAME, createUiServer } from "../src/ui/server.ts";

function extractCsrfToken(html: string): string {
  const match = html.match(/<meta\s+name="super-csrf-token"\s+content="([^"]+)"\s*\/?>/i);
  assert.ok(match && match[1], "Expected super-csrf-token meta tag in Mission Control HTML");
  return match[1];
}

function rawHttpPost(
  port: number,
  path: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolveReq({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rejectReq);
    req.write(body);
    req.end();
  });
}

test("UI server serves Mission Control HTML with CSRF token and executes live tools + MCP calls", async () => {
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
    assert.equal(htmlRes.headers.get("access-control-allow-origin"), null);
    const html = await htmlRes.text();
    assert.ok(html.includes("Super CLI"));
    assert.ok(html.includes("MCP JSON-RPC 2.0 Inspector"));

    const csrfToken = extractCsrfToken(html);
    assert.match(csrfToken, /^[a-f0-9]{64}$/);

    const runRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
        Origin: baseUrl,
      },
      body: JSON.stringify({ tool: "super_doctor", arguments: { path: repoRoot } }),
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.headers.get("access-control-allow-origin"), null);
    const runPayload = (await runRes.json()) as { ok: boolean; data: { healthy: boolean } };
    assert.equal(runPayload.ok, true);
    assert.equal(runPayload.data.healthy, true);

    const mcpRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "super_status", arguments: {} },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpPayload = (await mcpRes.json()) as { jsonrpc: string; id: number; result: { isError: boolean } };
    assert.equal(mcpPayload.jsonrpc, "2.0");
    assert.equal(mcpPayload.id, 7);
    assert.equal(mcpPayload.result.isError, false);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("UI server rejects cross-origin, text/plain, invalid Host, and missing/bad CSRF token requests with 403", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  let backendInvoked = false;
  const baseBackend = createRuntimeBackend();
  const server = createUiServer({
    cwd: repoRoot,
    backend: {
      id: baseBackend.id,
      getInfo(cwd) {
        backendInvoked = true;
        return baseBackend.getInfo(cwd);
      },
      scanSecrets(targetDir) {
        backendInvoked = true;
        return baseBackend.scanSecrets(targetDir);
      },
    },
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = extractCsrfToken(html);

    const runBody = JSON.stringify({ tool: "super_status", arguments: {} });
    const mcpBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "super_status", arguments: {} },
    });

    // 1. text/plain cross-origin POST (preflight-free CSRF) on /api/run and /api/mcp
    for (const [endpoint, body] of [
      ["/api/run", runBody],
      ["/api/mcp", mcpBody],
    ] as const) {
      const textPlainRes = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          [CSRF_HEADER_NAME]: csrfToken,
        },
        body,
      });
      assert.equal(textPlainRes.status, 403, `Expected 403 for text/plain on ${endpoint}`);

      // 2. Foreign Origin with application/json and valid token
      const foreignOriginRes = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
          [CSRF_HEADER_NAME]: csrfToken,
        },
        body,
      });
      assert.equal(foreignOriginRes.status, 403, `Expected 403 for foreign Origin on ${endpoint}`);

      // 3. Sandboxed null Origin
      const nullOriginRes = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "null",
          [CSRF_HEADER_NAME]: csrfToken,
        },
        body,
      });
      assert.equal(nullOriginRes.status, 403, `Expected 403 for null Origin on ${endpoint}`);

      // 4. Missing CSRF token
      const missingTokenRes = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body,
      });
      assert.equal(missingTokenRes.status, 403, `Expected 403 for missing CSRF token on ${endpoint}`);

      // 5. Invalid CSRF token
      const badTokenRes = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: "0".repeat(csrfToken.length),
        },
        body,
      });
      assert.equal(badTokenRes.status, 403, `Expected 403 for wrong CSRF token on ${endpoint}`);

      // 6. Forged Host header (DNS rebinding)
      const forgedHostRes = await rawHttpPost(
        addr.port,
        endpoint,
        {
          Host: `evil.example:${addr.port}`,
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: csrfToken,
          "Content-Length": String(Buffer.byteLength(body)),
        },
        body,
      );
      assert.equal(forgedHostRes.statusCode, 403, `Expected 403 for forged Host on ${endpoint}`);
    }

    assert.equal(backendInvoked, false, "Rejected requests must not invoke any tool");
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("UI server rejects oversized JSON payloads with HTTP 413", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const server = createUiServer(
    {
      cwd: repoRoot,
      backend: createRuntimeBackend(),
    },
    { maxBodyBytes: 128 },
  );

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = extractCsrfToken(html);

    const oversizedBody = JSON.stringify({
      tool: "super_status",
      arguments: { padding: "x".repeat(512) },
    });

    const runRes = await fetch(`${baseUrl}/api/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: oversizedBody,
    });
    assert.equal(runRes.status, 413);

    const mcpRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: oversizedBody,
    });
    assert.equal(mcpRes.status, 413);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
