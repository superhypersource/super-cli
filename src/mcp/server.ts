import { createInterface } from "node:readline";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS, executeCoreTool, findToolByName } from "../core/tools.ts";
import type {
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcResponse,
  ToolContext,
  ToolJsonSchema,
} from "../types.ts";

const MCP_PROTOCOL_VERSION = "2024-11-05";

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

function describeJsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function matchesSchemaType(expectedType: string, value: unknown): boolean {
  switch (expectedType) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

export function validateToolArguments(
  schema: ToolJsonSchema,
  rawArgs: unknown,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (rawArgs !== undefined && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
    return { ok: false, error: `Invalid arguments: expected object, got ${describeJsonType(rawArgs)}` };
  }

  const args = (rawArgs ?? {}) as Record<string, unknown>;

  if (Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
        return { ok: false, error: `Missing required argument: ${key}` };
      }
    }
  }

  for (const [key, value] of Object.entries(args)) {
    const propSchema = schema.properties[key];
    if (!propSchema) {
      if (schema.additionalProperties === false) {
        return { ok: false, error: `Unknown argument: ${key}` };
      }
      continue;
    }

    if (!matchesSchemaType(propSchema.type, value)) {
      return {
        ok: false,
        error: `Invalid argument "${key}": expected ${propSchema.type}, got ${describeJsonType(value)}`,
      };
    }
  }

  return { ok: true, args };
}

function extractRequestId(parsed: unknown): JsonRpcId {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const candidate = (parsed as { id?: unknown }).id;
  if (typeof candidate === "string" || typeof candidate === "number") {
    return candidate;
  }
  return null;
}

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher for easy testing and clean transport separation.
 */
export async function handleMcpMessage(
  raw: unknown,
  ctx: ToolContext,
): Promise<JsonRpcResponse | null> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return errorResponse(null, -32600, "Invalid Request");
  }

  const req = raw as Partial<JsonRpcRequest>;
  const hasId = Object.prototype.hasOwnProperty.call(req, "id");
  const id: JsonRpcId = req.id ?? null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return errorResponse(id, -32600, "Invalid JSON-RPC 2.0 request");
  }

  // Notifications carry no id and expect no reply.
  if (!hasId) {
    return null;
  }

  if (
    req.params !== undefined &&
    (typeof req.params !== "object" || req.params === null || Array.isArray(req.params))
  ) {
    return errorResponse(id, -32602, "Invalid params: expected object");
  }

  const params = req.params ?? {};

  switch (req.method) {
    case "initialize":
      return okResponse(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: CLI_NAME,
          version: CLI_VERSION,
        },
      });

    case "ping":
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
      const tool = typeof toolName === "string" ? findToolByName(toolName) : undefined;
      if (!tool) {
        return errorResponse(id, -32602, `Unknown or missing tool name: ${String(toolName)}`);
      }
      const validation = validateToolArguments(tool.inputSchema, params.arguments);
      if (!validation.ok) {
        return errorResponse(id, -32602, validation.error);
      }

      const result = await executeCoreTool(tool.name, validation.args, ctx);
      return okResponse(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
        isError: !result.ok,
      });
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

export interface McpStdioIo {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server.
 * Diagnostics must go to stderr so stdout remains strictly valid JSON-RPC frames.
 */
export async function startMcpStdioServer(
  ctx: ToolContext,
  io: McpStdioIo = {},
): Promise<void> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const rl = createInterface({
    input,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      output.write(`${JSON.stringify(errorResponse(null, -32700, "Parse error"))}\n`);
      continue;
    }

    let response: JsonRpcResponse | null;
    try {
      response = await handleMcpMessage(parsed, ctx);
    } catch (err) {
      const reqId = extractRequestId(parsed);
      const message = err instanceof Error ? err.message : "Internal error";
      response = errorResponse(reqId, -32603, `Internal error: ${message}`);
    }

    if (response !== null) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}
