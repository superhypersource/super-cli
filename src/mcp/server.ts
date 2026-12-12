import { createInterface } from "node:readline";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS, executeCoreTool, findToolByName } from "../core/tools.ts";
import type {
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcResponse,
  ToolContext,
} from "../types.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_TOOL_FORBIDDEN_CODE = -32001;

export interface McpHandlerOptions {
  allowedTools?: ReadonlySet<string>;
}

function isValidRequestId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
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

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher for easy testing and clean transport separation.
 */
export async function handleMcpMessage(
  raw: unknown,
  ctx: ToolContext,
  options?: McpHandlerOptions,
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

  // Notifications carry no id and expect no reply.
  if (!hasId) {
    return null;
  }

  const id: JsonRpcId = req.id ?? null;
  const params =
    typeof req.params === "object" && req.params !== null && !Array.isArray(req.params)
      ? req.params
      : {};
  const allowedTools = options?.allowedTools;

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

    case "tools/list": {
      const visibleTools = allowedTools
        ? CORE_TOOLS.filter((tool) => allowedTools.has(tool.name))
        : CORE_TOOLS;
      return okResponse(id, {
        tools: visibleTools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });
    }

    case "tools/call": {
      const toolName = params.name;
      if (typeof toolName !== "string" || !findToolByName(toolName)) {
        return errorResponse(id, -32602, `Unknown or missing tool name: ${String(toolName)}`);
      }
      if (allowedTools && !allowedTools.has(toolName)) {
        return errorResponse(
          id,
          MCP_TOOL_FORBIDDEN_CODE,
          `Tool "${toolName}" is not allowed over this transport`,
        );
      }
      const rawArgs = params.arguments;
      const toolArgs =
        typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};

      try {
        const result = await executeCoreTool(toolName, toolArgs, ctx);
        return okResponse(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
          isError: !result.ok,
        });
      } catch (err) {
        return errorResponse(
          id,
          -32602,
          err instanceof Error ? err.message : "Tool execution rejected",
        );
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
 */
export async function startMcpStdioServer(ctx: ToolContext): Promise<void> {
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify(errorResponse(null, -32700, "Parse error"))}\n`);
      continue;
    }

    let response: JsonRpcResponse | null;
    try {
      response = await handleMcpMessage(parsed, ctx);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      response = errorResponse(null, -32603, message);
    }

    if (response !== null) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  }
}
