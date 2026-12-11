import { createInterface } from "node:readline";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS, executeCoreTool, findToolByName } from "../core/tools.ts";
import { createMcpLifecycle } from "../lifecycle.ts";
import type {
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcResponse,
  ToolContext,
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
      if (typeof toolName !== "string" || !findToolByName(toolName)) {
        return errorResponse(id, -32602, `Unknown or missing tool name: ${String(toolName)}`);
      }
      const rawArgs = params.arguments;
      const toolArgs =
        typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};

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

export interface McpStdioServerOptions {
  input?: NodeJS.ReadableStream;
  output?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  shutdownTimeoutMs?: number | string;
  registerSignals?: boolean;
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server.
 * Diagnostics must go to stderr so stdout remains strictly valid JSON-RPC frames.
 */
export async function startMcpStdioServer(
  ctx: ToolContext,
  options: McpStdioServerOptions = {},
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const rl = createInterface({
    input,
    crlfDelay: Infinity,
  });

  let activeRequest: Promise<void> = Promise.resolve();

  const lifecycle = createMcpLifecycle({
    serviceName: "super-cli-mcp",
    rl,
    stderr,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    waitForDrain: () => activeRequest.catch(() => {}),
  });

  if (options.registerSignals !== false) {
    lifecycle.attachSignals();
  }

  try {
    for await (const line of rl) {
      if (lifecycle.isShuttingDown()) {
        break;
      }

      const trimmed = line.trim();
      if (trimmed.length === 0) continue;

      const work = (async () => {
        let response: JsonRpcResponse | null;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          response = await handleMcpMessage(parsed, ctx);
        } catch {
          response = errorResponse(null, -32700, "Parse error");
        }

        if (response !== null) {
          output.write(`${JSON.stringify(response)}\n`);
        }
      })();

      activeRequest = work;
      await work;
    }
  } finally {
    lifecycle.detachSignals();
    rl.close();
  }
}
