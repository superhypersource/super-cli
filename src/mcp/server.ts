import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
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
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS, executeCoreTool, findToolByName, PathContainmentError } from "../core/tools.ts";
import type {
  JsonRpcId,
  JsonRpcResponse,
  ToolContext,
} from "../types.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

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
 * Creates an official @modelcontextprotocol/sdk Server instance wired to super-cli tools and resources.
 */
export function createMcpServer(ctx: ToolContext): Server {
  const server = new Server(
    {
      name: CLI_NAME,
      version: CLI_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: CORE_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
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

    try {
      const result = await executeCoreTool(toolName, toolArgs, ctx);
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
      if (err instanceof PathContainmentError) {
        throw new McpError(ErrorCode.InvalidParams, err.message, { code: err.code });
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
): Promise<JsonRpcResponse | null> {
  const frame = normalizeFrame(raw);
  if (frame.kind === "error") {
    return frame.response;
  }

  const server = createMcpServer(ctx);
  let resolveResponse: ((msg: JsonRpcResponse) => void) | undefined;
  const responsePromise = new Promise<JsonRpcResponse>((resolve) => {
    resolveResponse = resolve;
  });

  const transport: Transport = {
    async start() {},
    async send(message) {
      resolveResponse?.(message as unknown as JsonRpcResponse);
    },
    async close() {},
  };

  await server.connect(transport);
  try {
    transport.onmessage?.(frame.message);
    if (frame.kind === "notification") {
      await Promise.resolve();
      return null;
    }
    return await responsePromise;
  } finally {
    await server.close();
  }
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server using @modelcontextprotocol/sdk.
 * Diagnostics must go to stderr so stdout remains strictly valid JSON-RPC frames.
 */
export async function startMcpStdioServer(ctx: ToolContext): Promise<void> {
  const server = createMcpServer(ctx);
  const sdkInput = new PassThrough();
  const transport = new StdioServerTransport(sdkInput, process.stdout);

  const pendingResponses = new Map<string | number, () => void>();
  const rawSend = transport.send.bind(transport);
  transport.send = async (message: JSONRPCMessage) => {
    await rawSend(message);
    if ("id" in message && isValidRequestId(message.id)) {
      const done = pendingResponses.get(message.id);
      if (done) {
        pendingResponses.delete(message.id);
        done();
      }
    }
  };

  await server.connect(transport);

  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        await rawSend(
          errorResponse(null, ErrorCode.ParseError, "Parse error") as unknown as JSONRPCMessage,
        );
        continue;
      }

      const frame = normalizeFrame(parsed);
      if (frame.kind === "error") {
        await rawSend(frame.response as unknown as JSONRPCMessage);
        continue;
      }

      if (frame.kind === "notification") {
        sdkInput.write(`${JSON.stringify(frame.message)}\n`);
        await Promise.resolve();
        continue;
      }

      const donePromise = new Promise<void>((resolve) => {
        pendingResponses.set(frame.id, resolve);
      });
      sdkInput.write(`${JSON.stringify(frame.message)}\n`);
      await donePromise;
    }
  } finally {
    sdkInput.end();
    await server.close();
  }
}
