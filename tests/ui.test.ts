import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { CORE_TOOLS } from "../src/core/tools.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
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
    assert.ok(html.includes("--shs-color-surface-void"));
    assert.ok(html.includes("--bg-void: var(--shs-color-surface-void)"));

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

    // Malformed JSON returns HTTP 400 with -32700 Parse error
    const parseErrRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: "{not valid json",
    });
    assert.equal(parseErrRes.status, 400);
    const parseErrPayload = (await parseErrRes.json()) as {
      id: unknown;
      error: { code: number };
    };
    assert.equal(parseErrPayload.id, null);
    assert.equal(parseErrPayload.error.code, -32700);

    // Invalid tool arguments preserve request id and never return -32700
    const invalidArgsRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "req-invalid-1",
        method: "tools/call",
        params: { name: "super_forge", arguments: { sector: "unknown-sector" } },
      }),
    });
    assert.equal(invalidArgsRes.status, 200);
    const invalidArgsPayload = (await invalidArgsRes.json()) as {
      id: string;
      error: { code: number };
    };
    assert.equal(invalidArgsPayload.id, "req-invalid-1");
    assert.equal(invalidArgsPayload.error.code, -32602);

    // Missing path error preserves request id and never returns -32700
    const missingPathRes = await fetch(`${baseUrl}/api/mcp`, {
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
          arguments: { path: "/nonexistent-super-cli-path-xyz" },
        },
      }),
    });
    assert.equal(missingPathRes.status, 200);
    const missingPathPayload = (await missingPathRes.json()) as {
      id: number;
      result?: { isError: boolean };
      error?: { code: number };
    };
    assert.equal(missingPathPayload.id, 99);
    assert.notEqual(missingPathPayload.error?.code, -32700);
    assert.equal(missingPathPayload.result?.isError, true);

    for (const { tool, args } of [
      { tool: "super_mesh", args: { path: repoRoot, strict: false } },
      { tool: "super_verify", args: { path: repoRoot } },
      { tool: "super_forge", args: { sector: "retail", path: repoRoot, execute: false } },
    ]) {
      const apiRunRes = await fetch(`${baseUrl}/api/run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: csrfToken,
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
          [CSRF_HEADER_NAME]: csrfToken,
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

test("UI server discovers all tools and resources via /api/mcp and surfaces live error responses", async () => {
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
    const csrfToken = extractCsrfToken(liveHtml);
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

    const authHeaders = {
      "Content-Type": "application/json",
      [CSRF_HEADER_NAME]: csrfToken,
    };

    // initialize
    const initRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string } };
    assert.equal(initJson.result.protocolVersion, "2025-03-26");

    // tools/list returns all 6 CORE_TOOLS with inputSchema
    const toolsRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(toolsRes.status, 200);
    const toolsJson = (await toolsRes.json()) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
    };
    assert.equal(toolsJson.result.tools.length, CORE_TOOLS.length);
    const discoveredNames = toolsJson.result.tools.map((t) => t.name);
    for (const tool of CORE_TOOLS) {
      assert.ok(discoveredNames.includes(tool.name), `Expected tools/list to include ${tool.name}`);
    }
    const forgeSchema = toolsJson.result.tools.find((t) => t.name === "super_forge")?.inputSchema;
    assert.ok(forgeSchema && "sector" in forgeSchema.properties && "execute" in forgeSchema.properties);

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

test("renderMissionControlHtml renders explicit demo mode with all registered tools", () => {
  const demoHtml = renderMissionControlHtml("superhypersource/super-cli", { mode: "demo" });
  assert.ok(demoHtml.includes('data-mission-control-mode="demo"'));
  assert.ok(demoHtml.includes('const MISSION_CONTROL_MODE = "demo"'));
  assert.ok(demoHtml.includes('id="demo-mode-badge"'));
  assert.ok(demoHtml.includes("DEMO MODE"));
  assert.ok(demoHtml.includes("super://runtime"));
  assert.ok(demoHtml.includes('id="inspector-tab-history"'));
  assert.ok(demoHtml.includes('id="inspector-tab-logs"'));
  assert.ok(demoHtml.includes('id="inspector-tab-protocol"'));
  assert.ok(demoHtml.includes('id="log-level-select"'));
  assert.ok(demoHtml.includes("logging/setLevel"));
  for (const tool of CORE_TOOLS) {
    assert.ok(demoHtml.includes(tool.name), `Expected demo HTML to include ${tool.name}`);
  }
});

function parseSseFrames(rawSse: string): Array<Record<string, unknown>> {
  return rawSse
    .split(/\r?\n\r?\n/)
    .map((block) =>
      block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => {
          const rest = line.slice(5);
          return rest.startsWith(" ") ? rest.slice(1) : rest;
        })
        .join("\n")
        .trim(),
    )
    .filter(Boolean)
    .map((jsonText) => JSON.parse(jsonText) as Record<string, unknown>);
}

test("POST /api/mcp streams SSE progress and log notifications and persists logging/setLevel across HTTP requests", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const orgRoot = resolve(repoRoot, "..");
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
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = extractCsrfToken(html);

    // 1. SSE request for super_mesh_run streams notifications/progress and notifications/message before final JSON-RPC response
    const sseRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "sse-1",
        method: "tools/call",
        params: {
          name: "super_mesh_run",
          arguments: {
            path: orgRoot,
            steps: [
              { node: "super-cli", tool: "super_status", arguments: {} },
              { node: "super-cli", tool: "super_status", arguments: {} },
            ],
          },
          _meta: { progressToken: "http-tok-1" },
        },
      }),
    });
    assert.equal(sseRes.status, 200);
    assert.ok(
      (sseRes.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream"),
      "Expected text/event-stream response when Accept includes text/event-stream",
    );

    const frames = parseSseFrames(await sseRes.text());
    assert.ok(frames.length >= 3, `Expected multiple SSE frames, got ${frames.length}`);
    const lastFrame = frames[frames.length - 1];
    assert.equal(lastFrame.id, "sse-1", "Final SSE frame must be the JSON-RPC response");
    assert.ok("result" in lastFrame);

    const beforeFinal = frames.slice(0, -1);
    assert.ok(
      beforeFinal.some(
        (f) =>
          f.method === "notifications/progress" &&
          (f.params as { progressToken?: unknown })?.progressToken === "http-tok-1",
      ),
      "Expected notifications/progress frame before final response",
    );
    assert.ok(
      beforeFinal.some(
        (f) =>
          f.method === "notifications/message" &&
          (f.params as { level?: string })?.level === "info",
      ),
      "Expected info notifications/message frame at default debug level",
    );

    // 2. Set server log level to warning via plain JSON POST /api/mcp
    const setLevelRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "set-lvl",
        method: "logging/setLevel",
        params: { level: "warning" },
      }),
    });
    assert.equal(setLevelRes.status, 200);
    assert.ok((setLevelRes.headers.get("content-type") ?? "").includes("application/json"));
    assert.deepEqual(await setLevelRes.json(), { jsonrpc: "2.0", id: "set-lvl", result: {} });

    // 3. Subsequent SSE call suppresses info logs while still delivering warning logs
    const filteredSseRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "sse-2",
        method: "tools/call",
        params: {
          name: "super_mesh_run",
          arguments: {
            path: orgRoot,
            steps: [
              { node: "super-cli", tool: "super_status", arguments: {} },
              { node: "super-cli", tool: "super_status", arguments: {} },
            ],
          },
          _meta: { progressToken: "http-tok-2" },
        },
      }),
    });
    assert.equal(filteredSseRes.status, 200);
    const filteredFrames = parseSseFrames(await filteredSseRes.text());
    const logFrames = filteredFrames.filter((f) => f.method === "notifications/message");
    assert.ok(
      logFrames.every((f) => {
        const level = (f.params as { level?: string })?.level;
        return level !== "debug" && level !== "info";
      }),
      "Expected debug/info notifications to be filtered after logging/setLevel warning",
    );
    assert.ok(
      logFrames.some((f) => (f.params as { level?: string })?.level === "warning"),
      "Expected warning notification to still be delivered",
    );
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("POST /api/mcp SSE propagates client disconnect to AbortSignal for in-flight tool calls", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  let markStarted!: () => void;
  const started = new Promise<void>((r) => {
    markStarted = r;
  });
  let markAborted!: () => void;
  const aborted = new Promise<void>((r) => {
    markAborted = r;
  });
  let markBackendFinished!: () => void;
  const backendFinished = new Promise<void>((r) => {
    markBackendFinished = r;
  });
  const progressMessages: string[] = [];

  const baseBackend = createRuntimeBackend();
  const server = createUiServer({
    cwd: repoRoot,
    backend: {
      ...baseBackend,
      scanSecrets: async () => {
        markStarted();
        await new Promise((r) => setTimeout(r, 80));
        markBackendFinished();
        return {
          targetDir: repoRoot,
          backend: baseBackend.id,
          filesScanned: 0,
          findings: [],
          passed: true,
        };
      },
    },
    emitProgress: (update) => {
      if (update.message) progressMessages.push(update.message);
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

    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: "abort-1",
      method: "tools/call",
      params: {
        name: "super_secret_scan",
        arguments: {},
        _meta: { progressToken: "abort-tok" },
      },
    });

    const req = httpRequest({
      host: "127.0.0.1",
      port: addr.port,
      method: "POST",
      path: "/api/mcp",
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        [CSRF_HEADER_NAME]: csrfToken,
        "Content-Length": String(Buffer.byteLength(payload)),
      },
    });
    req.on("error", () => {
      markAborted();
    });
    req.write(payload);
    req.end();

    await started;
    req.destroy();
    await aborted;
    await backendFinished;
    // Allow microtasks to settle and verify post-abort completion was suppressed by AbortSignal
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(
      progressMessages.includes("Starting super_secret_scan"),
      "Expected tool to start before disconnect",
    );
    assert.ok(
      !progressMessages.includes("Completed super_secret_scan"),
      "Expected AbortSignal to cancel tool before completion progress notification",
    );

    // Subsequent request on the same server still succeeds cleanly after client disconnect
    const pingRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [CSRF_HEADER_NAME]: csrfToken,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: "after-abort", method: "ping" }),
    });
    assert.equal(pingRes.status, 200);
    assert.deepEqual(await pingRes.json(), { jsonrpc: "2.0", id: "after-abort", result: {} });
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
