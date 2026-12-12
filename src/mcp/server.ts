import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS, executeCoreTool, findToolByName } from "../core/tools.ts";
import type {
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcResponse,
  McpLogEntry,
  McpProgressUpdate,
  MeshEnvelope,
  ToolContext,
} from "../types.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export interface McpHandleOptions {
  signal?: AbortSignal;
  sendNotification?: (frame: Record<string, unknown>) => void;
  onCancel?: (requestId: unknown, reason?: unknown) => void;
}

export interface McpStdioServerOptions {
  input?: Readable;
  output?: Writable;
}

function isValidRequestId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function requestKey(id: JsonRpcId): string {
  return JSON.stringify(id);
}

function okResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function errorResponse(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function parseMeshEnvelope(raw: unknown): MeshEnvelope | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.traceId !== "string" || obj.traceId.trim().length === 0) {
    return undefined;
  }
  const hopCount = typeof obj.hopCount === "number" && Number.isFinite(obj.hopCount) ? obj.hopCount : 0;
  const maxHops = typeof obj.maxHops === "number" && Number.isFinite(obj.maxHops) ? obj.maxHops : 12;
  const depth = typeof obj.depth === "number" && Number.isFinite(obj.depth) ? obj.depth : 0;
  const maxDepth = typeof obj.maxDepth === "number" && Number.isFinite(obj.maxDepth) ? obj.maxDepth : 4;
  const deadlineMs =
    typeof obj.deadlineMs === "number" && Number.isFinite(obj.deadlineMs)
      ? obj.deadlineMs
      : Date.now() + 30_000;
  const visitedEdges = Array.isArray(obj.visitedEdges)
    ? obj.visitedEdges.filter((edge): edge is string => typeof edge === "string")
    : [];

  return {
    traceId: obj.traceId,
    ...(typeof obj.parentSpanId === "string" ? { parentSpanId: obj.parentSpanId } : {}),
    hopCount,
    maxHops,
    depth,
    maxDepth,
    deadlineMs,
    visitedEdges,
  };
}

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher for easy testing and clean transport separation.
 */
export async function handleMcpMessage(
  raw: unknown,
  ctx: ToolContext,
  options: McpHandleOptions = {},
): Promise<JsonRpcResponse | null> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return errorResponse(null, -32600, "Invalid Request");
  }

  const req = raw as Partial<JsonRpcRequest>;
  const hasId = Object.prototype.hasOwnProperty.call(req, "id");

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    const id: JsonRpcId = hasId && isValidRequestId(req.id) ? req.id : null;
    return errorResponse(id, -32600, "Invalid JSON-RPC 2.0 request");
  }

  if (hasId && !isValidRequestId(req.id)) {
    return errorResponse(null, -32600, "Invalid JSON-RPC 2.0 request id");
  }

  const params =
    typeof req.params === "object" && req.params !== null && !Array.isArray(req.params)
      ? req.params
      : {};

  // Notifications carry no id and expect no reply.
  if (!hasId) {
    if (req.method === "notifications/cancelled") {
      options.onCancel?.(params.requestId, params.reason);
    }
    return null;
  }

  const id: JsonRpcId = req.id ?? null;

  switch (req.method) {
    case "initialize":
      return okResponse(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: {},
          logging: {},
        },
        serverInfo: {
          name: CLI_NAME,
          version: CLI_VERSION,
        },
      });

    case "ping":
      return okResponse(id, {});

    case "logging/setLevel":
      return okResponse(id, {});

    case "tools/list":
      return okResponse(id, {
        tools: CORE_TOOLS.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });

    case "tools/call": {
      const toolName = params.name;
      if (typeof toolName !== "string" || !findToolByName(toolName)) {
        return errorResponse(id, -32602, `Unknown or missing tool name: ${String(toolName)}`);
      }
      const rawArgs = params.arguments;
      const toolArgs =
        typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};

      const meta =
        typeof params._meta === "object" && params._meta !== null && !Array.isArray(params._meta)
          ? (params._meta as Record<string, unknown>)
          : undefined;
      const rawToken = meta?.progressToken;
      const progressToken =
        typeof rawToken === "string" || (typeof rawToken === "number" && Number.isFinite(rawToken))
          ? rawToken
          : undefined;
      const signal = options.signal ?? ctx.signal;

      const emitProgress = (update: McpProgressUpdate): void => {
        ctx.emitProgress?.(update);
        if (progressToken === undefined || signal?.aborted) return;
        options.sendNotification?.({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: {
            progressToken,
            progress: update.progress,
            ...(typeof update.total === "number" ? { total: update.total } : {}),
            ...(typeof update.message === "string" ? { message: update.message } : {}),
          },
        });
      };

      const emitLog = (entry: McpLogEntry): void => {
        ctx.emitLog?.(entry);
        if (signal?.aborted) return;
        options.sendNotification?.({
          jsonrpc: "2.0",
          method: "notifications/message",
          params: {
            level: entry.level,
            logger: entry.logger ?? CLI_NAME,
            data: entry.data,
          },
        });
      };

      const toolCtx: ToolContext = {
        ...ctx,
        signal,
        emitProgress,
        emitLog,
        mesh: parseMeshEnvelope(meta?.mesh) ?? ctx.mesh,
      };

      if (signal?.aborted) {
        return null;
      }

      emitProgress({ progress: 0, total: 2, message: `Starting ${toolName}` });

      try {
        const result = await executeCoreTool(toolName, toolArgs, toolCtx);
        if (signal?.aborted) {
          return null;
        }
        emitProgress({ progress: 2, total: 2, message: `Completed ${toolName}` });
        return okResponse(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
          isError: !result.ok,
        });
      } catch (err: unknown) {
        if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
          return null;
        }
        throw err;
      }
    }

    case "resources/list":
      return okResponse(id, {
        resources: [
          {
            uri: "super://runtime",
            name: "Runtime Info",
            description: "Active super-cli runtime and Phase 2 Rust seam status",
            mimeType: "application/json",
          },
        ],
      });

    case "resources/read": {
      const uri = params.uri;
      if (uri !== "super://runtime") {
        return errorResponse(id, -32602, `Unknown resource URI: ${String(uri)}`);
      }
      return okResponse(id, {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(ctx.backend.getInfo(ctx.cwd), null, 2),
          },
        ],
      });
    }

    default:
      return errorResponse(id, -32601, `Method not found: ${req.method}`);
  }
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server.
 * Diagnostics must go to stderr so stdout remains strictly valid JSON-RPC frames.
 * Incoming lines are read without blocking on in-flight tool calls so notifications/cancelled
 * can immediately abort active requests.
 */
export function startMcpStdioServer(
  ctx: ToolContext,
  options: McpStdioServerOptions = {},
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const rl = createInterface({
    input,
    crlfDelay: Infinity,
  });
  const activeRequests = new Map<string, AbortController>();
  let requestQueue = Promise.resolve();

  const writeFrame = (frame: unknown): void => {
    output.write(`${JSON.stringify(frame)}\n`);
  };

  const handleCancel = (targetId: unknown, reason?: unknown): void => {
    if (!isValidRequestId(targetId)) return;
    const key = requestKey(targetId);
    const controller = activeRequests.get(key);
    if (controller) {
      controller.abort(typeof reason === "string" ? reason : "Request cancelled");
      activeRequests.delete(key);
    }
  };

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      requestQueue = requestQueue.then(() => {
        writeFrame(errorResponse(null, -32700, "Parse error"));
      });
      return;
    }

    // Dispatch notifications/cancelled immediately without waiting on in-flight tool calls.
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).jsonrpc === "2.0" &&
      !Object.prototype.hasOwnProperty.call(parsed, "id") &&
      (parsed as Record<string, unknown>).method === "notifications/cancelled"
    ) {
      const rawParams = (parsed as Record<string, unknown>).params;
      const cancelParams =
        typeof rawParams === "object" && rawParams !== null && !Array.isArray(rawParams)
          ? (rawParams as Record<string, unknown>)
          : {};
      handleCancel(cancelParams.requestId, cancelParams.reason);
      return;
    }

    const hasValidId =
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.prototype.hasOwnProperty.call(parsed, "id") &&
      isValidRequestId((parsed as Record<string, unknown>).id);

    const requestId: JsonRpcId | null = hasValidId
      ? ((parsed as Record<string, unknown>).id as JsonRpcId)
      : null;
    const key = hasValidId ? requestKey(requestId) : null;
    const controller = key !== null ? new AbortController() : null;
    if (key !== null && controller !== null) {
      activeRequests.set(key, controller);
    }

    requestQueue = requestQueue.then(async () => {
      try {
        if (controller?.signal.aborted) {
          return;
        }
        const response = await handleMcpMessage(parsed, ctx, {
          signal: controller?.signal,
          sendNotification: writeFrame,
          onCancel: handleCancel,
        });
        if (response !== null && !controller?.signal.aborted) {
          writeFrame(response);
        }
      } catch (err: unknown) {
        if (!controller?.signal.aborted) {
          const message = err instanceof Error ? err.message : String(err);
          writeFrame(errorResponse(hasValidId ? requestId : null, -32603, message));
        }
      } finally {
        if (key !== null) {
          activeRequests.delete(key);
        }
      }
    });
  });

  return new Promise<void>((resolveDone) => {
    rl.once("close", () => {
      void requestQueue.finally(() => {
        for (const controller of activeRequests.values()) {
          controller.abort("Transport closed");
        }
        activeRequests.clear();
        resolveDone();
      });
    });
  });
}
