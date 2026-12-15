import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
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
  for (const tool of CORE_TOOLS) {
    assert.ok(demoHtml.includes(tool.name), `Expected demo HTML to include ${tool.name}`);
  }
});

interface MockElement {
  id: string;
  value: string;
  textContent: string;
  innerHTML: string;
  className: string;
  type: string;
  checked: boolean;
  required: boolean;
  placeholder: string;
  style: Record<string, string>;
  children: MockElement[];
  classList: {
    add: (cls: string) => void;
    remove: (cls: string) => void;
    toggle: (cls: string, force?: boolean) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: (key: string, value: string) => void;
  getAttribute: (key: string) => string | null;
  appendChild: (child: MockElement) => MockElement;
  addEventListener: (event: string, listener: (ev: unknown) => unknown) => void;
  querySelectorAll: (selector: string) => MockElement[];
  click: () => Promise<void>;
}

interface DeferredRequest {
  url: string;
  body: Record<string, unknown>;
  resolve: (response: { ok: boolean; status: number; body: unknown }) => void;
  reject: (err: Error) => void;
}

function createMockElement(id = ""): MockElement {
  const listeners = new Map<string, Array<(ev: unknown) => unknown>>();
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  let innerHtmlValue = "";
  const el: MockElement = {
    id,
    value: "",
    textContent: "",
    get innerHTML() {
      return innerHtmlValue;
    },
    set innerHTML(val: string) {
      innerHtmlValue = val;
      if (val === "") {
        el.children = [];
      }
    },
    className: "",
    type: "",
    checked: false,
    required: false,
    placeholder: "",
    style: {},
    children: [],
    classList: {
      add: (cls: string) => {
        classes.add(cls);
      },
      remove: (cls: string) => {
        classes.delete(cls);
      },
      toggle: (cls: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(cls)) classes.delete(cls);
          else classes.add(cls);
        } else if (force) {
          classes.add(cls);
        } else {
          classes.delete(cls);
        }
      },
      contains: (cls: string) => classes.has(cls),
    },
    setAttribute: (key: string, value: string) => {
      attrs.set(key, String(value));
    },
    getAttribute: (key: string) => attrs.get(key) ?? null,
    appendChild: (child: MockElement) => {
      el.children.push(child);
      return child;
    },
    addEventListener: (event: string, listener: (ev: unknown) => unknown) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    querySelectorAll: (selector: string) => {
      const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (!attrMatch) return [];
      const attrName = attrMatch[1];
      return el.children.filter((child) => child.getAttribute(attrName) !== null);
    },
    async click() {
      for (const fn of listeners.get("click") ?? []) {
        await fn({ currentTarget: el, preventDefault() {} });
      }
    },
  };
  return el;
}

function flushMicrotasks(turns = 8): Promise<void> {
  return new Promise((resolveFlush) => {
    let remaining = turns;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolveFlush();
      } else {
        setImmediate(step);
      }
    };
    setImmediate(step);
  });
}

function mountDashboardScript(
  html: string,
  fetchImpl: (url: string, init?: { body?: string }) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>,
) {
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch && scriptMatch[1], "Expected inline <script> in Mission Control HTML");

  const elements = new Map<string, MockElement>();
  const getEl = (id: string): MockElement => {
    let el = elements.get(id);
    if (!el) {
      el = createMockElement(id);
      if (id.endsWith("-error-panel") || id === "mcp-raw-wrap" || id === "inspector-resources-view") {
        el.classList.add("hidden");
      }
      elements.set(id, el);
    }
    return el;
  };

  const csrfMatch = html.match(/<meta\s+name="super-csrf-token"\s+content="([^"]+)"\s*\/?>/i);
  const csrfToken = csrfMatch ? csrfMatch[1] : "";
  const sandbox = {
    document: {
      getElementById: getEl,
      querySelector: (sel: string) => {
        if (sel === 'meta[name="super-csrf-token"]' && csrfToken) {
          return { getAttribute: () => csrfToken };
        }
        return null;
      },
      createElement: () => createMockElement(),
    },
    fetch: fetchImpl,
    performance,
    console,
    setTimeout,
    clearTimeout,
    Promise,
  };

  vm.runInNewContext(scriptMatch[1], sandbox);
  return { getEl };
}

function createDeferredFetchController() {
  const pending: DeferredRequest[] = [];

  const fetchImpl = (url: string, init?: { body?: string }) =>
    new Promise<{ ok: boolean; status: number; text: () => Promise<string> }>((resolveFetch, rejectFetch) => {
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      pending.push({
        url,
        body,
        resolve: ({ ok, status, body: resBody }) => {
          resolveFetch({
            ok,
            status,
            text: async () => (typeof resBody === "string" ? resBody : JSON.stringify(resBody)),
          });
        },
        reject: rejectFetch,
      });
    });

  const take = (predicate: (req: DeferredRequest) => boolean, description: string): DeferredRequest => {
    const idx = pending.findIndex(predicate);
    assert.notEqual(idx, -1, `Expected in-flight request matching: ${description}`);
    return pending.splice(idx, 1)[0];
  };

  return { fetchImpl, pending, take };
}

const SAMPLE_TOOLS = [
  {
    name: "super_status",
    description: "Status tool",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "super_doctor",
    description: "Doctor tool",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
  },
];

const SAMPLE_RESOURCES = [
  { uri: "super://runtime", name: "Runtime", mimeType: "application/json", description: "Runtime metadata" },
  { uri: "super://tools", name: "Tools", mimeType: "text/plain", description: "Tools list" },
];

test("Mission Control bootstrap() and #run-all-btn parallelize independent requests and guard stale responses", async () => {
  const html = renderMissionControlHtml("/workspace/demo", {
    mode: "live",
    csrfToken: "a".repeat(64),
  });
  const controller = createDeferredFetchController();
  const { getEl } = mountDashboardScript(html, controller.fetchImpl);

  await flushMicrotasks();

  // Stage 1: refreshOverview() and discoverCapabilities() (initialize) start concurrently.
  const initReq = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "initialize",
    "bootstrap initialize",
  );
  const overviewStatus1 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_status",
    "bootstrap overview super_status",
  );
  const overviewDoctor1 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_doctor",
    "bootstrap overview super_doctor",
  );
  const overviewScan1 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_secret_scan",
    "bootstrap overview super_secret_scan",
  );
  assert.equal(controller.pending.length, 0);

  // Resolve initialize while overview (including super_secret_scan) is still pending.
  initReq.resolve({
    ok: true,
    status: 200,
    body: { jsonrpc: "2.0", id: initReq.body.id, result: { protocolVersion: "2025-03-26" } },
  });
  await flushMicrotasks();

  // Stage 2: tools/list and resources/list run concurrently while super_secret_scan is still pending.
  const toolsListReq = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "tools/list",
    "bootstrap tools/list",
  );
  const resourcesListReq = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "resources/list",
    "bootstrap resources/list",
  );
  toolsListReq.resolve({
    ok: true,
    status: 200,
    body: { jsonrpc: "2.0", id: toolsListReq.body.id, result: { tools: SAMPLE_TOOLS } },
  });
  resourcesListReq.resolve({
    ok: true,
    status: 200,
    body: { jsonrpc: "2.0", id: resourcesListReq.body.id, result: { resources: SAMPLE_RESOURCES } },
  });
  await flushMicrotasks();

  // Stage 3: runCliTab() and sendMcp() BOTH start concurrently before super_secret_scan finishes!
  const bootstrapCliReq = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_status",
    "bootstrap runCliTab",
  );
  const bootstrapMcpReq = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "tools/call",
    "bootstrap sendMcp",
  );

  // Resolve CLI and MCP while overview scan is STILL pending, confirming UI populates early.
  bootstrapCliReq.resolve({
    ok: true,
    status: 200,
    body: { ok: true, summary: "cli-bootstrap-ok", data: { healthy: true } },
  });
  bootstrapMcpReq.resolve({
    ok: true,
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: bootstrapMcpReq.body.id,
      result: { isError: false, content: [{ type: "text", text: "mcp-bootstrap-ok" }] },
    },
  });
  await flushMicrotasks();

  assert.ok(getEl("cli-output").textContent.includes("cli-bootstrap-ok"));
  assert.ok(getEl("mcp-res").textContent.includes("mcp-bootstrap-ok"));
  assert.equal(getEl("mcp-res-status").textContent, "OK");

  // Finish initial overview requests.
  overviewStatus1.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { nodeVersion: "v22.0.0", platform: "linux", arch: "x64", backend: "phase1-ts" } },
  });
  overviewDoctor1.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { checks: [{ name: "node", ok: true, detail: "v22" }] } },
  });
  overviewScan1.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { filesScanned: 12, findings: [] } },
  });
  await flushMicrotasks();
  assert.equal(getEl("scan-files").textContent, "12 files");
  assert.equal(getEl("stat-backend").textContent, "phase1-ts");

  // #run-all-btn (Tools tab): dispatches overview, CLI, and MCP in one parallel batch.
  const runAllPromise1 = getEl("run-all-btn").click();
  await flushMicrotasks();

  const runAllStatus1 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_status",
    "run-all #1 super_status (overview or cli)",
  );
  const runAllStatus1b = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_status",
    "run-all #1 super_status (second)",
  );
  const runAllDoctor1 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_doctor",
    "run-all #1 super_doctor",
  );
  const runAllScan1 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_secret_scan",
    "run-all #1 super_secret_scan",
  );
  const runAllMcp1 = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "tools/call",
    "run-all #1 sendMcp",
  );

  // Trigger a second overlapping #run-all-btn click BEFORE the first finishes to test stale-response guards.
  const runAllPromise2 = getEl("run-all-btn").click();
  await flushMicrotasks();

  const runAllStatus2 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_status",
    "run-all #2 super_status (first)",
  );
  const runAllStatus2b = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_status",
    "run-all #2 super_status (second)",
  );
  const runAllDoctor2 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_doctor",
    "run-all #2 super_doctor",
  );
  const runAllScan2 = controller.take(
    (r) => r.url === "/api/run" && r.body.tool === "super_secret_scan",
    "run-all #2 super_secret_scan",
  );
  const runAllMcp2 = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "tools/call",
    "run-all #2 sendMcp",
  );

  // Resolve batch #2 FIRST (newer responses).
  const freshOverviewStatus = {
    ok: true,
    summary: "cli-fresh",
    data: { nodeVersion: "v22.9.9", platform: "linux", arch: "x64", backend: "fresh-backend" },
  };
  runAllStatus2.resolve({ ok: true, status: 200, body: freshOverviewStatus });
  runAllStatus2b.resolve({ ok: true, status: 200, body: freshOverviewStatus });
  runAllDoctor2.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { checks: [{ name: "fresh-check", ok: true, detail: "ok" }] } },
  });
  runAllScan2.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { filesScanned: 99, findings: [] } },
  });
  runAllMcp2.resolve({
    ok: true,
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: runAllMcp2.body.id,
      result: { isError: false, content: [{ type: "text", text: "mcp-fresh" }] },
    },
  });
  await runAllPromise2;

  assert.equal(getEl("stat-backend").textContent, "fresh-backend");
  assert.equal(getEl("scan-files").textContent, "99 files");
  assert.ok(getEl("cli-output").textContent.includes("cli-fresh"));
  assert.ok(getEl("mcp-res").textContent.includes("mcp-fresh"));

  // Now resolve batch #1 (STALE responses) — none of the panels may be overwritten!
  const staleOverviewStatus = {
    ok: true,
    summary: "cli-stale",
    data: { nodeVersion: "v18.0.0", platform: "linux", arch: "x64", backend: "stale-backend" },
  };
  runAllStatus1.resolve({ ok: true, status: 200, body: staleOverviewStatus });
  runAllStatus1b.resolve({ ok: true, status: 200, body: staleOverviewStatus });
  runAllDoctor1.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { checks: [{ name: "stale-check", ok: false, detail: "stale" }] } },
  });
  runAllScan1.resolve({
    ok: true,
    status: 200,
    body: { ok: false, data: { filesScanned: 1, findings: [{ file: "a", line: 1, rule: "stale" }] } },
  });
  runAllMcp1.resolve({
    ok: false,
    status: 500,
    body: { error: { code: -32000, message: "stale-error" } },
  });
  await runAllPromise1;

  assert.equal(getEl("stat-backend").textContent, "fresh-backend");
  assert.equal(getEl("scan-files").textContent, "99 files");
  assert.equal(getEl("scan-pill").textContent, "CLEAN");
  assert.ok(getEl("cli-output").textContent.includes("cli-fresh"));
  assert.ok(!getEl("cli-output").textContent.includes("cli-stale"));
  assert.ok(getEl("mcp-res").textContent.includes("mcp-fresh"));
  assert.equal(getEl("mcp-error-panel").classList.contains("hidden"), true);

  // Switch to Resources tab and verify readResource() stale guard + #run-all-btn concurrency with resources/read.
  await getEl("inspector-tab-resources").click();
  await flushMicrotasks();
  const initialReadReq = controller.take(
    (r) => r.url === "/api/mcp" && r.body.method === "resources/read",
    "initial resources/read on tab switch",
  );
  // Click second resource while first read is still pending.
  const resourceButtons = getEl("mcp-resources-list").children;
  assert.equal(resourceButtons.length, 2);
  await resourceButtons[1].click();
  await flushMicrotasks();
  const secondReadReq = controller.take(
    (r) =>
      r.url === "/api/mcp" &&
      r.body.method === "resources/read" &&
      (r.body.params as { uri?: string })?.uri === "super://tools",
    "second resources/read",
  );

  // Resolve second (newer) read first, then first (stale) read.
  secondReadReq.resolve({
    ok: true,
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: secondReadReq.body.id,
      result: { contents: [{ uri: "super://tools", mimeType: "text/plain", text: "fresh-resource-content" }] },
    },
  });
  await flushMicrotasks();
  assert.equal(getEl("mcp-resource-content").textContent, "fresh-resource-content");

  initialReadReq.resolve({
    ok: true,
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: initialReadReq.body.id,
      result: { contents: [{ uri: "super://runtime", mimeType: "application/json", text: '{"stale":true}' }] },
    },
  });
  await flushMicrotasks();
  assert.equal(getEl("mcp-resource-content").textContent, "fresh-resource-content");

  // Clicking #run-all-btn in Resources tab dispatches overview, CLI, and resources/read concurrently.
  const runAllResPromise = getEl("run-all-btn").click();
  await flushMicrotasks();
  const resTabStatus1 = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_status", "res run-all status 1");
  const resTabStatus2 = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_status", "res run-all status 2");
  const resTabDoctor = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_doctor", "res run-all doctor");
  const resTabScan = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_secret_scan", "res run-all scan");
  const resTabRead = controller.take(
    (r) =>
      r.url === "/api/mcp" &&
      r.body.method === "resources/read" &&
      (r.body.params as { uri?: string })?.uri === "super://tools",
    "res run-all resources/read",
  );

  resTabStatus1.resolve({ ok: true, status: 200, body: freshOverviewStatus });
  resTabStatus2.resolve({ ok: true, status: 200, body: freshOverviewStatus });
  resTabDoctor.resolve({ ok: true, status: 200, body: { ok: true, data: { checks: [] } } });
  resTabScan.resolve({ ok: true, status: 200, body: { ok: true, data: { filesScanned: 5, findings: [] } } });
  resTabRead.resolve({
    ok: true,
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: resTabRead.body.id,
      result: { contents: [{ uri: "super://tools", mimeType: "text/plain", text: "refreshed-resource" }] },
    },
  });
  await runAllResPromise;
  assert.equal(getEl("mcp-resource-content").textContent, "refreshed-resource");
});

test("Mission Control isolates partial failures across concurrent panels and preserves demo mode", async () => {
  const html = renderMissionControlHtml("/workspace/demo", {
    mode: "live",
    csrfToken: "b".repeat(64),
  });
  const controller = createDeferredFetchController();
  const { getEl } = mountDashboardScript(html, controller.fetchImpl);

  await flushMicrotasks();

  // Fail super_secret_scan with HTTP 500 while discovery, CLI, and MCP run concurrently.
  const initReq = controller.take((r) => r.url === "/api/mcp" && r.body.method === "initialize", "init");
  const statusReq = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_status", "status");
  const doctorReq = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_doctor", "doctor");
  const scanReq = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_secret_scan", "scan");

  scanReq.resolve({ ok: false, status: 500, body: { error: "Scan crashed" } });
  statusReq.resolve({
    ok: true,
    status: 200,
    body: { ok: true, data: { nodeVersion: "v22", platform: "linux", arch: "x64", backend: "phase1-ts" } },
  });
  doctorReq.resolve({ ok: true, status: 200, body: { ok: true, data: { checks: [] } } });

  initReq.resolve({
    ok: true,
    status: 200,
    body: { jsonrpc: "2.0", id: initReq.body.id, result: { protocolVersion: "2025-03-26" } },
  });
  await flushMicrotasks();

  const toolsReq = controller.take((r) => r.url === "/api/mcp" && r.body.method === "tools/list", "tools/list");
  const resReq = controller.take((r) => r.url === "/api/mcp" && r.body.method === "resources/list", "resources/list");
  toolsReq.resolve({ ok: true, status: 200, body: { jsonrpc: "2.0", id: toolsReq.body.id, result: { tools: SAMPLE_TOOLS } } });
  resReq.resolve({ ok: true, status: 200, body: { jsonrpc: "2.0", id: resReq.body.id, result: { resources: SAMPLE_RESOURCES } } });
  await flushMicrotasks();

  const cliReq = controller.take((r) => r.url === "/api/run" && r.body.tool === "super_status", "cli");
  const mcpReq = controller.take((r) => r.url === "/api/mcp" && r.body.method === "tools/call", "mcp");

  // CLI succeeds while MCP returns isError: true.
  cliReq.resolve({ ok: true, status: 200, body: { ok: true, summary: "cli-survived", data: {} } });
  mcpReq.resolve({
    ok: true,
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: mcpReq.body.id,
      result: { isError: true, content: [{ type: "text", text: '{"summary":"Tool failed cleanly"}' }] },
    },
  });
  await flushMicrotasks();

  // Scan error rendered in scan card, MCP error rendered in MCP error panel, CLI succeeded cleanly.
  assert.equal(getEl("scan-pill").textContent, "HTTP 500");
  assert.equal(getEl("mcp-res-status").textContent, "isError: true");
  assert.equal(getEl("mcp-error-panel").classList.contains("hidden"), false);
  assert.equal(getEl("mcp-error-message").textContent, "Tool failed cleanly");
  assert.ok(getEl("cli-output").textContent.includes("cli-survived"));
  assert.equal(getEl("cli-error-panel").classList.contains("hidden"), true);

  // Demo mode bootstraps cleanly without invoking fetch().
  const demoHtml = renderMissionControlHtml("superhypersource/super-cli", { mode: "demo" });
  let fetchCalledInDemo = false;
  const demoMount = mountDashboardScript(demoHtml, async () => {
    fetchCalledInDemo = true;
    throw new Error("fetch must not be called in demo mode");
  });
  await flushMicrotasks(12);
  assert.equal(fetchCalledInDemo, false);
  assert.equal(demoMount.getEl("mcp-res-status").textContent, "DEMO OK");
  assert.ok(demoMount.getEl("cli-output").textContent.includes("$ super "));
  assert.equal(demoMount.getEl("stat-backend").textContent, "pages-demo");
});
