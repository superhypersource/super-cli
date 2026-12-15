import { createInterface } from "node:readline";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SetLevelRequestSchema,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS, executeCoreTool, findToolByName } from "../core/tools.ts";
import type {
  JsonRpcId,
  JsonRpcResponse,
  McpLogEntry,
  McpLogLevel,
  McpProgressUpdate,
  MeshEnvelope,
  ToolContext,
} from "../types.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export const MCP_LOG_LEVEL_SEVERITY: Record<McpLogLevel, number> = {
  debug: 0,
  info: 1,
  notice: 2,
  warning: 3,
  error: 4,
  critical: 5,
  alert: 6,
  emergency: 7,
};

export interface McpLogLevelState {
  level: McpLogLevel;
}

export function isMcpLogLevel(value: unknown): value is McpLogLevel {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(MCP_LOG_LEVEL_SEVERITY, value)
  );
}

export function shouldEmitLog(entryLevel: McpLogLevel, minLevel: McpLogLevel): boolean {
  return MCP_LOG_LEVEL_SEVERITY[entryLevel] >= MCP_LOG_LEVEL_SEVERITY[minLevel];
}

export interface McpHandleOptions {
  signal?: AbortSignal;
  sendNotification?: (frame: Record<string, unknown>) => void;
  onCancel?: (requestId: unknown, reason?: unknown) => void;
  logLevelState?: McpLogLevelState;
}

export interface McpStdioServerOptions {
  input?: Readable;
  output?: Writable;
}

const schemaValidator = new AjvJsonSchemaValidator();
const toolValidators = new Map(
  CORE_TOOLS.map((tool) => [tool.name, schemaValidator.getValidator(tool.inputSchema)]),
);

function errorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function isValidRequestId(value: unknown): value is string | number {
  return typeof value === "string" || (typeof value === "number" && Number.isInteger(value));
}

function extractFrameId(raw: Record<string, unknown>): JsonRpcId {
  return isValidRequestId(raw.id) ? raw.id : null;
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

function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const active = signals.filter((s): s is AbortSignal => s !== undefined);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

function normalizeFrame(raw: unknown):
  | { kind: "error"; response: JsonRpcResponse }
  | { kind: "notification"; message: JSONRPCMessage }
  | { kind: "request"; id: string | number; message: JSONRPCMessage } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "error", response: errorResponse(null, ErrorCode.InvalidRequest, "Invalid Request") };
  }

  const record = raw as Record<string, unknown>;
  const hasId = Object.prototype.hasOwnProperty.call(record, "id");

  if (record.jsonrpc !== "2.0" || typeof record.method !== "string") {
    return {
      kind: "error",
      response: errorResponse(extractFrameId(record), ErrorCode.InvalidRequest, "Invalid JSON-RPC 2.0 request"),
    };
  }

  if (hasId && !isValidRequestId(record.id)) {
    return {
      kind: "error",
      response: errorResponse(null, ErrorCode.InvalidRequest, "Invalid JSON-RPC 2.0 request id"),
    };
  }

  const normalized: Record<string, unknown> = {
    jsonrpc: "2.0",
    method: record.method,
  };
  if (hasId) {
    normalized.id = record.id;
  }

  if (record.method === "initialize") {
    const rawParams =
      typeof record.params === "object" && record.params !== null && !Array.isArray(record.params)
        ? (record.params as Record<string, unknown>)
        : {};
    normalized.params = {
      ...rawParams,
      protocolVersion:
        typeof rawParams.protocolVersion === "string"
          ? rawParams.protocolVersion
          : MCP_PROTOCOL_VERSION,
      capabilities:
        typeof rawParams.capabilities === "object" &&
        rawParams.capabilities !== null &&
        !Array.isArray(rawParams.capabilities)
          ? rawParams.capabilities
          : {},
      clientInfo:
        typeof rawParams.clientInfo === "object" &&
        rawParams.clientInfo !== null &&
        !Array.isArray(rawParams.clientInfo)
          ? rawParams.clientInfo
          : { name: "mcp-client", version: "0.0.0" },
    };
  } else if (record.params !== undefined) {
    normalized.params = record.params;
  }

  if (!hasId) {
    return { kind: "notification", message: normalized as unknown as JSONRPCMessage };
  }

  return {
    kind: "request",
    id: record.id as string | number,
    message: normalized as unknown as JSONRPCMessage,
  };
}

/**
 * Creates an official @modelcontextprotocol/sdk Server instance wired to super-cli tools,
 * resources, logging, progress notifications, mesh trace envelopes, and cancellation.
 */
export function createMcpServer(ctx: ToolContext, options: McpHandleOptions = {}): Server {
  const server = new Server(
    {
      name: CLI_NAME,
      version: CLI_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        logging: {},
      },
    },
  );

  const logLevelState: McpLogLevelState = options.logLevelState ?? { level: "debug" };

  server.setRequestHandler(SetLevelRequestSchema, async (request) => {
    const requestedLevel = request.params.level;
    if (!isMcpLogLevel(requestedLevel)) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Unsupported log level: ${String(requestedLevel)}`,
      );
    }
    logLevelState.level = requestedLevel;
    return {};
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: CORE_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const toolName = request.params.name;
    const tool = findToolByName(toolName);
    if (!tool) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown or missing tool name: ${String(toolName)}`);
    }

    const rawArgs = request.params.arguments;
    if (
      rawArgs !== undefined &&
      (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Invalid arguments for ${toolName}: expected an object`);
    }

    const toolArgs = (rawArgs ?? {}) as Record<string, unknown>;
    const validator = toolValidators.get(toolName);
    if (validator) {
      const validation = validator(toolArgs);
      if (!validation.valid) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Invalid arguments for ${toolName}: ${validation.errorMessage ?? "schema validation failed"}`,
        );
      }
    }

    const meta =
      typeof request.params._meta === "object" &&
      request.params._meta !== null &&
      !Array.isArray(request.params._meta)
        ? (request.params._meta as Record<string, unknown>)
        : undefined;
    const rawToken = meta?.progressToken;
    const progressToken =
      typeof rawToken === "string" || (typeof rawToken === "number" && Number.isFinite(rawToken))
        ? rawToken
        : undefined;

    const signal = combineSignals(extra.signal, options.signal, ctx.signal);

    const emitProgress = (update: McpProgressUpdate): void => {
      ctx.emitProgress?.(update);
      if (progressToken === undefined || signal?.aborted) return;
      const params = {
        progressToken,
        progress: update.progress,
        ...(typeof update.total === "number" ? { total: update.total } : {}),
        ...(typeof update.message === "string" ? { message: update.message } : {}),
      };
      if (options.sendNotification) {
        options.sendNotification({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params,
        });
      } else {
        void extra
          .sendNotification({
            method: "notifications/progress",
            params,
          })
          .catch(() => {});
      }
    };

    const emitLog = (entry: McpLogEntry): void => {
      if (!shouldEmitLog(entry.level, logLevelState.level)) return;
      ctx.emitLog?.(entry);
      if (signal?.aborted) return;
      const params = {
        level: entry.level,
        logger: entry.logger ?? CLI_NAME,
        data: entry.data,
      };
      if (options.sendNotification) {
        options.sendNotification({
          jsonrpc: "2.0",
          method: "notifications/message",
          params,
        });
      } else {
        void extra
          .sendNotification({
            method: "notifications/message",
            params,
          })
          .catch(() => {});
      }
    };

    const toolCtx: ToolContext = {
      ...ctx,
      signal,
      emitProgress,
      emitLog,
      mesh: parseMeshEnvelope(meta?.mesh) ?? ctx.mesh,
    };

    if (signal?.aborted) {
      throw new Error("Request cancelled");
    }

    emitProgress({ progress: 0, total: 2, message: `Starting ${toolName}` });

    try {
      const result = await executeCoreTool(toolName, toolArgs, toolCtx);
      if (signal?.aborted) {
        throw new Error("Request cancelled");
      }
      emitProgress({ progress: 2, total: 2, message: `Completed ${toolName}` });
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
        isError: !result.ok,
      };
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({ ok: false, error: message }, null, 2),
          },
        ],
        isError: true,
      };
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: "super://runtime",
        name: "Runtime Info",
        description: "Active super-cli runtime and Phase 2 Rust seam status",
        mimeType: "application/json",
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri;
    if (uri !== "super://runtime") {
      throw new McpError(ErrorCode.InvalidParams, `Unknown resource URI: ${String(uri)}`);
    }
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(ctx.backend.getInfo(ctx.cwd), null, 2),
        },
      ],
    };
  });

  return server;
}

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher backed by the official MCP SDK Server.
 * Used by HTTP POST /api/mcp and unit tests.
 */
export async function handleMcpMessage(
  raw: unknown,
  ctx: ToolContext,
  options: McpHandleOptions = {},
): Promise<JsonRpcResponse | null> {
  const frame = normalizeFrame(raw);
  if (frame.kind === "error") {
    return frame.response;
  }

  if (frame.kind === "notification") {
    const msg = frame.message as { method?: unknown; params?: unknown };
    if (msg.method === "notifications/cancelled") {
      const cancelParams =
        typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {};
      options.onCancel?.(cancelParams.requestId, cancelParams.reason);
    }
    return null;
  }

  if (options.signal?.aborted || ctx.signal?.aborted) {
    return null;
  }

  const server = createMcpServer(ctx, options);
  let resolveResponse: ((msg: JsonRpcResponse | null) => void) | undefined;
  const responsePromise = new Promise<JsonRpcResponse | null>((resolve) => {
    resolveResponse = resolve;
  });

  const onAbort = () => {
    resolveResponse?.(null);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  ctx.signal?.addEventListener("abort", onAbort, { once: true });

  const transport: Transport = {
    async start() {},
    async send(message) {
      if ("id" in message && isValidRequestId(message.id)) {
        resolveResponse?.(message as unknown as JsonRpcResponse);
      } else {
        options.sendNotification?.(message as unknown as Record<string, unknown>);
      }
    },
    async close() {},
  };

  await server.connect(transport);
  try {
    transport.onmessage?.(frame.message);
    return await responsePromise;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    ctx.signal?.removeEventListener("abort", onAbort);
    await server.close();
  }
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server using @modelcontextprotocol/sdk.
 * Diagnostics must go to stderr so stdout remains strictly valid JSON-RPC frames.
 * Incoming lines are read without blocking on in-flight tool calls so notifications/cancelled
 * can immediately abort active requests while preserving deterministic sequential execution.
 */
export async function startMcpStdioServer(
  ctx: ToolContext,
  options: McpStdioServerOptions = {},
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const server = createMcpServer(ctx);
  const sdkInput = new PassThrough();
  const transport = new StdioServerTransport(sdkInput, output);

  const pendingResponses = new Map<string | number, () => void>();
  const cancelledIds = new Set<string | number>();
  const rawSend = transport.send.bind(transport);
  transport.send = async (message: JSONRPCMessage) => {
    if ("id" in message && isValidRequestId(message.id)) {
      if (cancelledIds.has(message.id)) {
        cancelledIds.delete(message.id);
        return;
      }
      await rawSend(message);
      const done = pendingResponses.get(message.id);
      if (done) {
        pendingResponses.delete(message.id);
        done();
      }
      return;
    }
    await rawSend(message);
  };

  await server.connect(transport);

  const rl = createInterface({
    input,
    crlfDelay: Infinity,
  });

  let requestQueue = Promise.resolve();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      requestQueue = requestQueue.then(async () => {
        await rawSend(
          errorResponse(null, ErrorCode.ParseError, "Parse error") as unknown as JSONRPCMessage,
        );
      });
      return;
    }

    const frame = normalizeFrame(parsed);
    if (frame.kind === "error") {
      requestQueue = requestQueue.then(async () => {
        await rawSend(frame.response as unknown as JSONRPCMessage);
      });
      return;
    }

    // Dispatch notifications/cancelled immediately without waiting on in-flight tool calls.
    if (frame.kind === "notification") {
      const msg = frame.message as { method?: unknown; params?: unknown };
      if (msg.method === "notifications/cancelled") {
        const cancelParams =
          typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
            ? (msg.params as Record<string, unknown>)
            : {};
        if (isValidRequestId(cancelParams.requestId)) {
          cancelledIds.add(cancelParams.requestId);
          const done = pendingResponses.get(cancelParams.requestId);
          if (done) {
            pendingResponses.delete(cancelParams.requestId);
            done();
          }
        }
        sdkInput.write(`${JSON.stringify(frame.message)}\n`);
        return;
      }

      requestQueue = requestQueue.then(async () => {
        sdkInput.write(`${JSON.stringify(frame.message)}\n`);
        await Promise.resolve();
      });
      return;
    }

    requestQueue = requestQueue.then(async () => {
      if (cancelledIds.has(frame.id)) {
        cancelledIds.delete(frame.id);
        return;
      }
      const donePromise = new Promise<void>((resolve) => {
        pendingResponses.set(frame.id, resolve);
      });
      sdkInput.write(`${JSON.stringify(frame.message)}\n`);
      await donePromise;
    });
  });

  await new Promise<void>((resolveDone) => {
    rl.once("close", () => {
      void requestQueue.finally(async () => {
        sdkInput.end();
        await server.close();
        resolveDone();
      });
    });
  });
}
