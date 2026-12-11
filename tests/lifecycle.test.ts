import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { createUiServer } from "../src/ui/server.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const cliEntry = resolve(repoRoot, "src", "cli.ts");

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function httpRequest(
  port: number,
  options: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
    agent?: http.Agent;
  },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolveRes, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method: options.method,
        path: options.path,
        headers: options.headers,
        agent: options.agent,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolveRes({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

test("UI server GET /health returns 200 when ready and 503 while draining", async () => {
  let draining = false;
  const server = createUiServer(
    { cwd: repoRoot, backend: createRuntimeBackend() },
    { isDraining: () => draining },
  );
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");

  try {
    const okRes = await httpRequest(addr.port, { method: "GET", path: "/health" });
    assert.equal(okRes.status, 200);
    const okBody = JSON.parse(okRes.body) as { status: string; ready: boolean; draining: boolean };
    assert.equal(okBody.status, "ok");
    assert.equal(okBody.ready, true);
    assert.equal(okBody.draining, false);

    draining = true;
    const drainRes = await httpRequest(addr.port, { method: "GET", path: "/health" });
    assert.equal(drainRes.status, 503);
    assert.equal(drainRes.headers.connection, "close");
    const drainBody = JSON.parse(drainRes.body) as { status: string; ready: boolean; draining: boolean };
    assert.equal(drainBody.status, "draining");
    assert.equal(drainBody.ready, false);
    assert.equal(drainBody.draining, true);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("UI server rejects oversized payloads on /api/run and /api/mcp with HTTP 413 and Connection: close", async () => {
  const server = createUiServer(
    { cwd: repoRoot, backend: createRuntimeBackend() },
    { maxBodyBytes: 512 },
  );
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");

  try {
    const oversizedRun = JSON.stringify({ tool: "super_doctor", arguments: { pad: "x".repeat(2048) } });
    const runRes = await httpRequest(addr.port, {
      method: "POST",
      path: "/api/run",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(oversizedRun)),
      },
      body: oversizedRun,
    });
    assert.equal(runRes.status, 413);
    assert.equal(runRes.headers.connection, "close");

    const oversizedMcp = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: { pad: "y".repeat(2048) },
    });
    const mcpRes = await httpRequest(addr.port, {
      method: "POST",
      path: "/api/mcp",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(oversizedMcp)),
      },
      body: oversizedMcp,
    });
    assert.equal(mcpRes.status, 413);
    assert.equal(mcpRes.headers.connection, "close");

    // Chunked streaming body exceeding limit without Content-Length
    const chunkedRes = await new Promise<{ status: number; headers: http.IncomingHttpHeaders }>(
      (resolveRes, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: addr.port,
            method: "POST",
            path: "/api/run",
            headers: {
              "Content-Type": "application/json",
              "Transfer-Encoding": "chunked",
            },
          },
          (response) => {
            response.resume();
            response.on("end", () => {
              resolveRes({ status: response.statusCode ?? 0, headers: response.headers });
            });
          },
        );
        req.on("error", (err) => {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== "ECONNRESET" && code !== "EPIPE") {
            reject(err);
          }
        });
        req.write('{"tool":"super_doctor","pad":"');
        req.write("z".repeat(1024));
        req.end('"}');
      },
    );
    assert.equal(chunkedRes.status, 413);
    assert.equal(chunkedRes.headers.connection, "close");
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("CLI ui exits cleanly on SIGTERM under keep-alive traffic and reports EADDRINUSE clearly", async () => {
  const port = await getFreePort();

  // 1. EADDRINUSE
  const blocker = net.createServer();
  await new Promise<void>((resolveListen) => blocker.listen(port, "127.0.0.1", () => resolveListen()));
  try {
    const bindFail = await new Promise<{ code: number | null; stderr: string }>((resolveExit) => {
      const child = spawn(process.execPath, [cliEntry, "ui", "--port", String(port)], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("exit", (code) => resolveExit({ code, stderr }));
    });
    assert.notEqual(bindFail.code, 0);
    assert.match(bindFail.stderr, /EADDRINUSE/i);
  } finally {
    await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()));
  }

  // 2. SIGTERM with active keep-alive connection
  const child = spawn(process.execPath, [cliEntry, "ui", "--port", String(port)], {
    env: {
      ...process.env,
      SUPER_CLI_SHUTDOWN_TIMEOUT_MS: "500",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  await new Promise<void>((resolveStart, reject) => {
    const timer = setTimeout(() => reject(new Error("super-cli ui failed to start")), 5000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("Super CLI Mission Control running at")) {
        clearTimeout(timer);
        resolveStart();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`super-cli ui exited early with code ${code}`));
    });
  });

  const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const health = await httpRequest(port, {
      method: "GET",
      path: "/health",
      agent: keepAliveAgent,
      headers: { Connection: "keep-alive" },
    });
    assert.equal(health.status, 200);

    const started = Date.now();
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ code, signal }));
    });

    child.kill("SIGTERM");
    const { code, signal } = await exitPromise;
    const elapsed = Date.now() - started;

    assert.equal(signal, null);
    assert.equal(code, 0);
    assert.ok(elapsed < 2000, `Expected bounded exit, took ${elapsed}ms`);
  } finally {
    keepAliveAgent.destroy();
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }
});

test("CLI mcp responds to ping and exits cleanly on SIGTERM without polluting stdout", async () => {
  const child = spawn(process.execPath, [cliEntry, "mcp"], {
    env: {
      ...process.env,
      SUPER_CLI_SHUTDOWN_TIMEOUT_MS: "500",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  try {
    const pingResponse = await new Promise<{ jsonrpc: string; id: unknown; result: Record<string, unknown> }>(
      (resolvePing, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for MCP ping response")), 5000);
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
          const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
          if (lines.length > 0) {
            clearTimeout(timer);
            resolvePing(JSON.parse(lines[0]) as { jsonrpc: string; id: unknown; result: Record<string, unknown> });
          }
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "ping-super", method: "ping" })}\n`);
      },
    );

    assert.equal(pingResponse.jsonrpc, "2.0");
    assert.equal(pingResponse.id, "ping-super");
    assert.deepEqual(pingResponse.result, {});

    const started = Date.now();
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ code, signal }));
    });

    child.kill("SIGTERM");
    const { code, signal } = await exitPromise;
    const elapsed = Date.now() - started;

    assert.equal(signal, null);
    assert.equal(code, 0);
    assert.ok(elapsed < 2000, `Expected bounded MCP shutdown, took ${elapsed}ms`);
    assert.match(stderr, /Received SIGTERM/);

    for (const line of stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)) {
      const parsed = JSON.parse(line) as { jsonrpc: string };
      assert.equal(parsed.jsonrpc, "2.0");
    }
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }
});
