import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import type { JsonRpcResponse, McpToolAnnotations, MeshProgressEvent } from "../types.ts";

export const DEFAULT_ALLOWED_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "NODE_ENV",
  "LANG",
  "LC_ALL",
  "SYSTEMROOT",
  "COMSPEC",
] as const;

/**
 * Builds a minimal child process environment from an allowlist of parent keys
 * merged with explicit per-node overrides. Never forwards full process.env.
 */
export function buildSanitizedChildEnv(
  overrides?: NodeJS.ProcessEnv,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  allowedKeys: readonly string[] = DEFAULT_ALLOWED_ENV_KEYS,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const key of allowedKeys) {
    const value = sourceEnv[key];
    if (value !== undefined) {
      sanitized[key] = value;
    }
  }
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) {
        delete sanitized[key];
      } else {
        sanitized[key] = value;
      }
    }
  }
  return sanitized;
}

export interface McpServerSpawnSpec {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo: Record<string, unknown>;
}

export interface McpToolSpec {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpToolCallOptions {
  meta?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (event: MeshProgressEvent) => void;
  onLog?: (entry: Record<string, unknown>) => void;
}

interface PendingRequest {
  resolve: (response: JsonRpcResponse) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
  cleanupAbort?: () => void;
}

/**
 * Bounded newline-delimited JSON-RPC 2.0 stdio MCP client.
 * Enforces timeouts and propagates notifications/cancelled to child servers on abort.
 */
export class StdioMcpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly rl: Interface;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly progressListeners = new Map<string, (event: MeshProgressEvent) => void>();
  private readonly logListeners = new Set<(entry: Record<string, unknown>) => void>();
  private readonly nonJsonStdoutLines: string[] = [];
  private stderrBuffer = "";
  private nextId = 1;
  private closed = false;

  constructor(spec: McpServerSpawnSpec) {
    this.child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: buildSanitizedChildEnv(spec.env),
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      if (this.stderrBuffer.length < 32_768) {
        this.stderrBuffer += chunk;
      }
    });

    this.rl = createInterface({
      input: this.child.stdout,
      crlfDelay: Infinity,
    });

    this.rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        this.nonJsonStdoutLines.push(trimmed);
        return;
      }

      if (typeof frame.method === "string" && !Object.prototype.hasOwnProperty.call(frame, "id")) {
        this.handleNotification(frame.method, frame.params);
        return;
      }

      const key = JSON.stringify(frame.id ?? null);
      const entry = this.pending.get(key);
      if (entry) {
        this.pending.delete(key);
        if (entry.timer) clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        entry.resolve(frame as unknown as JsonRpcResponse);
      }
    });

    this.child.on("error", (err) => {
      this.rejectAllPending(new Error(`MCP server spawn error: ${err.message}`));
    });

    this.child.on("close", (code, signal) => {
      this.closed = true;
      if (this.pending.size > 0) {
        const detail = this.stderrBuffer.trim();
        this.rejectAllPending(
          new Error(
            `MCP server closed unexpectedly (code=${String(code)}, signal=${String(signal)})${detail ? `: ${detail}` : ""}`,
          ),
        );
      }
    });
  }

  get stderr(): string {
    return this.stderrBuffer;
  }

  get invalidStdoutLines(): readonly string[] {
    return this.nonJsonStdoutLines;
  }

  private handleNotification(method: string, params: unknown): void {
    const obj =
      typeof params === "object" && params !== null && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : {};
    if (method === "notifications/progress" && obj.progressToken !== undefined) {
      const tokenKey = JSON.stringify(obj.progressToken);
      const listener = this.progressListeners.get(tokenKey);
      if (listener) {
        listener({
          progressToken: obj.progressToken as string | number,
          progress: typeof obj.progress === "number" ? obj.progress : 0,
          ...(typeof obj.total === "number" ? { total: obj.total } : {}),
          ...(typeof obj.message === "string" ? { message: obj.message } : {}),
        });
      }
    } else if (method === "notifications/message") {
      for (const listener of this.logListeners) {
        listener(obj);
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [key, entry] of this.pending) {
      this.pending.delete(key);
      if (entry.timer) clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      entry.reject(err);
    }
  }

  sendRawLine(line: string): void {
    if (this.closed || this.child.stdin.destroyed) {
      throw new Error("MCP client transport is closed");
    }
    this.child.stdin.write(`${line}\n`);
  }

  sendNotification(method: string, params?: Record<string, unknown>): void {
    const frame: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.sendRawLine(JSON.stringify(frame));
  }

  cancelRequest(requestId: string | number, reason = "cancelled"): void {
    if (this.closed || this.child.stdin.destroyed) return;
    try {
      this.sendNotification("notifications/cancelled", { requestId, reason });
    } catch {
      // Ignore write failures during shutdown.
    }
  }

  sendRequest(
    method: string,
    params?: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<JsonRpcResponse> {
    if (options.signal?.aborted) {
      const err = new Error("Request aborted before dispatch");
      err.name = "AbortError";
      return Promise.reject(err);
    }

    const id = this.nextId;
    this.nextId += 1;
    const key = JSON.stringify(id);
    const timeoutMs = options.timeoutMs ?? 10_000;

    return new Promise<JsonRpcResponse>((resolvePromise, rejectPromise) => {
      const entry: PendingRequest = {
        resolve: resolvePromise,
        reject: rejectPromise,
      };

      const failAndCancel = (err: Error, reason: string) => {
        if (!this.pending.has(key)) return;
        this.pending.delete(key);
        if (entry.timer) clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        this.cancelRequest(id, reason);
        rejectPromise(err);
      };

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        entry.timer = setTimeout(() => {
          const err = new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`);
          err.name = "TimeoutError";
          failAndCancel(err, "timeout");
        }, timeoutMs);
      }

      if (options.signal) {
        const onAbort = () => {
          const err = new Error(`MCP request "${method}" cancelled`);
          err.name = "AbortError";
          failAndCancel(err, "client_cancelled");
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanupAbort = () => {
          options.signal?.removeEventListener("abort", onAbort);
        };
      }

      this.pending.set(key, entry);

      try {
        const frame: Record<string, unknown> = {
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        };
        this.sendRawLine(JSON.stringify(frame));
      } catch (err) {
        this.pending.delete(key);
        if (entry.timer) clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async initialize(timeoutMs = 5_000): Promise<McpInitializeResult> {
    const res = await this.sendRequest(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "super-cli-mesh-client", version: "0.1.0" },
      },
      { timeoutMs },
    );
    if (res.error) {
      throw new Error(`initialize failed (${res.error.code}): ${res.error.message}`);
    }
    this.sendNotification("notifications/initialized");
    const result = (res.result ?? {}) as Record<string, unknown>;
    return {
      protocolVersion: String(result.protocolVersion ?? ""),
      capabilities:
        typeof result.capabilities === "object" && result.capabilities !== null
          ? (result.capabilities as Record<string, unknown>)
          : {},
      serverInfo:
        typeof result.serverInfo === "object" && result.serverInfo !== null
          ? (result.serverInfo as Record<string, unknown>)
          : {},
    };
  }

  async ping(timeoutMs = 5_000): Promise<void> {
    const res = await this.sendRequest("ping", {}, { timeoutMs });
    if (res.error) {
      throw new Error(`ping failed (${res.error.code}): ${res.error.message}`);
    }
  }

  async listTools(timeoutMs = 5_000): Promise<McpToolSpec[]> {
    const res = await this.sendRequest("tools/list", {}, { timeoutMs });
    if (res.error) {
      throw new Error(`tools/list failed (${res.error.code}): ${res.error.message}`);
    }
    const result = (res.result ?? {}) as { tools?: unknown };
    return Array.isArray(result.tools) ? (result.tools as McpToolSpec[]) : [];
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    options: McpToolCallOptions = {},
  ): Promise<JsonRpcResponse> {
    const tokenKey =
      options.meta?.progressToken !== undefined
        ? JSON.stringify(options.meta.progressToken)
        : null;
    if (tokenKey && options.onProgress) {
      this.progressListeners.set(tokenKey, options.onProgress);
    }
    if (options.onLog) {
      this.logListeners.add(options.onLog);
    }

    try {
      const params: Record<string, unknown> = {
        name,
        arguments: args,
        ...(options.meta ? { _meta: options.meta } : {}),
      };
      return await this.sendRequest("tools/call", params, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
    } finally {
      if (tokenKey) {
        this.progressListeners.delete(tokenKey);
      }
      if (options.onLog) {
        this.logListeners.delete(options.onLog);
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      this.rl.close();
      return;
    }
    this.closed = true;
    this.rl.close();
    try {
      this.child.stdin.end();
    } catch {
      // Ignore already-ended stdin
    }

    await new Promise<void>((resolveClose) => {
      const killTimer = setTimeout(() => {
        try {
          this.child.kill("SIGTERM");
        } catch {
          // ignore
        }
        const forceTimer = setTimeout(() => {
          try {
            this.child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolveClose();
        }, 500);
        forceTimer.unref();
      }, 400);
      killTimer.unref();

      this.child.once("close", () => {
        clearTimeout(killTimer);
        resolveClose();
      });
    });
  }
}
